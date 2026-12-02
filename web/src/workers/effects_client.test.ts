// vitest:effects_client (WP-10.64, ADR-0021 §3): the tab's side of the effects worker, with a fake
// worker. One worker serves every request; a Blob keeps one source number, so the worker can
// reuse its decode. A newer preview of the same source, size and effect replaces the one in flight
// (AbortError, and the worker is told), while other effects and sizes (the effect grid, the main
// preview) do not; an AbortSignal cancels a preview or a bake; a bake is capped at 2048 px; a
// worker that crashes fails its requests with `crashed`, and the next request starts a new one.
import { describe, expect, it, vi } from 'vitest';
import { presetSpec } from '@/core/effects/registry';
import { EffectsClient, EffectsError, IDLE_MS } from './effects_client';
import type { FromEffects, ToEffects } from './effects_protocol';

class FakeWorker {
  onmessage: ((e: MessageEvent<FromEffects>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly sent: ToEffects[] = [];
  terminated = false;
  postMessage(m: ToEffects) {
    this.sent.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  reply(m: FromEffects) {
    if (!this.terminated) this.onmessage?.({ data: m } as MessageEvent<FromEffects>);
  }
  crash(message: string) {
    if (!this.terminated) this.onerror?.({ message, preventDefault() {} } as ErrorEvent);
  }
  renders() {
    return this.sent.filter(
      (m): m is Extract<ToEffects, { type: 'render' }> => m.type === 'render',
    );
  }
}

function setup() {
  const workers: FakeWorker[] = [];
  const client = new EffectsClient(() => {
    const w = new FakeWorker();
    workers.push(w);
    return w as unknown as Worker;
  });
  return { client, workers };
}

const pixels = (id: number): FromEffects => ({
  type: 'preview',
  id,
  width: 2,
  height: 1,
  data: new Uint8ClampedArray(8),
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('EffectsClient', () => {
  it('sends renders to one worker and numbers each Blob once', async () => {
    const { client, workers } = setup();
    const a = new Blob(['a']);
    const b = new Blob(['b']);
    const p1 = client.preview(a, presetSpec('riso'), 600);
    const p2 = client.preview(a, presetSpec('crt'), 600);
    const p3 = client.preview(b, presetSpec('riso'), 600);
    expect(workers.length).toBe(1);
    const [r1, r2, r3] = workers[0]!.renders();
    expect([r1!.source, r2!.source, r3!.source]).toEqual([1, 1, 2]);
    expect(r1).toMatchObject({ blob: a, maxSide: 600, bake: false, spec: presetSpec('riso') });
    for (const r of [r1!, r2!, r3!]) workers[0]!.reply(pixels(r.id));
    expect(await p1).toEqual({ width: 2, height: 1, data: new Uint8ClampedArray(8) });
    await p2;
    await p3;
  });

  it('a newer preview of the same source, size and effect replaces the one in flight', async () => {
    const { client, workers } = setup();
    const src = new Blob(['x']);
    const old = client.preview(src, presetSpec('halftone', 'newsprint'), 600);
    const tile = client.preview(src, presetSpec('halftone'), 160);
    const other = client.preview(src, presetSpec('riso'), 600);
    const latest = client.preview(src, presetSpec('halftone', 'lines'), 600);
    const e = await rejection(old);
    expect((e as DOMException).name).toBe('AbortError');
    const w = workers[0]!;
    const [r1, r2, r3, r4] = w.renders();
    expect(w.sent).toContainEqual({ type: 'cancel', id: r1!.id });
    // A late answer to the replaced request is ignored (its bitmap freed).
    let closed = false;
    w.reply({
      type: 'preview',
      id: r1!.id,
      bitmap: { close: () => (closed = true) } as unknown as ImageBitmap,
    });
    expect(closed).toBe(true);
    for (const r of [r2!, r3!, r4!]) w.reply(pixels(r.id));
    await expect(tile).resolves.toBeTruthy();
    await expect(other).resolves.toBeTruthy();
    await expect(latest).resolves.toBeTruthy();
  });

  it('an AbortSignal cancels a preview or a bake, and an aborted signal sends nothing', async () => {
    const { client, workers } = setup();
    const ac = new AbortController();
    const p = client.bake(new Blob(['x']), presetSpec('dither'), { signal: ac.signal });
    ac.abort();
    expect(((await rejection(p)) as DOMException).name).toBe('AbortError');
    const id = workers[0]!.renders()[0]!.id;
    expect(workers[0]!.sent).toContainEqual({ type: 'cancel', id });
    const before = workers[0]!.sent.length;
    const q = client.preview(new Blob(['y']), presetSpec('dither'), 300, ac.signal);
    expect(((await rejection(q)) as DOMException).name).toBe('AbortError');
    expect(workers[0]!.sent.length).toBe(before);
  });

  it('bakes at most 2048 px and hands back the file, its type, size and hash', async () => {
    const { client, workers } = setup();
    const p = client.bake(new Blob(['x']), presetSpec('ascii'), { maxSide: 4000 });
    const q = client.bake(new Blob(['y']), presetSpec('ascii'));
    const [r1, r2] = workers[0]!.renders();
    expect([r1!.maxSide, r1!.bake, r2!.maxSide]).toEqual([2048, true, 2048]);
    const blob = new Blob(['webp'], { type: 'image/webp' });
    workers[0]!.reply({
      type: 'baked',
      id: r1!.id,
      blob,
      mime: 'image/webp',
      width: 2048,
      height: 1365,
      sha256: 'ab',
    });
    expect(await p).toEqual({ blob, mime: 'image/webp', width: 2048, height: 1365, sha256: 'ab' });
    workers[0]!.reply({ type: 'failed', id: r2!.id, code: 'encode_failed', message: 'no' });
    const e = await rejection(q);
    expect(e).toBeInstanceOf(EffectsError);
    expect((e as EffectsError).code).toBe('encode_failed');
  });

  it('a request the worker dropped rejects as aborted', async () => {
    const { client, workers } = setup();
    const p = client.preview(new Blob(['x']), presetSpec('crt'), 200);
    workers[0]!.reply({ type: 'dropped', id: workers[0]!.renders()[0]!.id });
    expect(((await rejection(p)) as DOMException).name).toBe('AbortError');
  });

  it('a crash fails the requests in flight; the next request starts a new worker', async () => {
    const { client, workers } = setup();
    const p = client.preview(new Blob(['x']), presetSpec('crt'), 200);
    const q = client.bake(new Blob(['x']), presetSpec('crt'));
    workers[0]!.crash('out of memory');
    for (const r of [p, q]) {
      const e = await rejection(r);
      expect((e as EffectsError).code).toBe('crashed');
    }
    expect(workers[0]!.terminated).toBe(true);
    const next = client.preview(new Blob(['y']), presetSpec('crt'), 200);
    expect(workers.length).toBe(2);
    workers[1]!.reply(pixels(workers[1]!.renders()[0]!.id));
    await expect(next).resolves.toBeTruthy();
  });

  it('dispose ends the worker and fails what is in flight', async () => {
    const { client, workers } = setup();
    const p = client.preview(new Blob(['x']), presetSpec('bitmap'), 200);
    client.dispose();
    expect(((await rejection(p)) as EffectsError).code).toBe('crashed');
    expect(workers[0]!.terminated).toBe(true);
  });

  it('ends a worker left idle (its decoded pictures go with it); the next request starts one', async () => {
    vi.useFakeTimers();
    try {
      const { client, workers } = setup();
      const p = client.preview(new Blob(['x']), presetSpec('bitmap'), 200);
      vi.advanceTimersByTime(IDLE_MS + 1000);
      // Busy: never ended while a request is in flight.
      expect(workers[0]!.terminated).toBe(false);
      workers[0]!.reply(pixels(workers[0]!.renders()[0]!.id));
      await p;
      vi.advanceTimersByTime(IDLE_MS - 1);
      expect(workers[0]!.terminated).toBe(false);
      // A request before the deadline keeps it.
      const q = client.preview(new Blob(['y']), presetSpec('bitmap'), 200);
      vi.advanceTimersByTime(IDLE_MS);
      expect(workers[0]!.terminated).toBe(false);
      workers[0]!.reply(pixels(workers[0]!.renders()[1]!.id));
      await q;
      vi.advanceTimersByTime(IDLE_MS);
      expect(workers[0]!.terminated).toBe(true);
      const r = client.preview(new Blob(['z']), presetSpec('bitmap'), 200);
      expect(workers.length).toBe(2);
      workers[1]!.reply(pixels(workers[1]!.renders()[0]!.id));
      await expect(r).resolves.toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

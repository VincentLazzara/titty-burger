// The library tab's side of the cut-out worker (WP-10.18; WP-10.63, ADR-0021 §2): the worker's
// requests for a mask go through the run's context (the tab holds the session) and come back as
// `segmented`, or as `segment_failed` with the service's own code; a stored cut-out goes with the
// run. A worker that dies while it cuts out a picture says `crashed` (the queue decides whether that
// picture is tried again; the next prepare starts a new worker), while a worker that dies before
// it is ready is a passing model_load failure, and a start that dispose() interrupts ends as one.
import { describe, expect, it } from 'vitest';
import type { RunContext } from '@/core/cutouts/queue';
import { CutoutError } from '@/core/cutouts/treatment';
import { WorkerRunner } from './client';
import type { FromWorker, ToWorker } from './protocol';

type Script = (w: FakeWorker, m: ToWorker) => void;

class FakeWorker {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly sent: ToWorker[] = [];
  terminated = false;
  constructor(private readonly script: Script) {}
  postMessage(m: ToWorker) {
    this.sent.push(m);
    queueMicrotask(() => this.script(this, m));
  }
  terminate() {
    this.terminated = true;
  }
  reply(m: FromWorker) {
    if (!this.terminated) this.onmessage?.({ data: m } as MessageEvent<FromWorker>);
  }
  crash(message: string) {
    if (!this.terminated) this.onerror?.({ message, preventDefault() {} } as ErrorEvent);
  }
}

function runner(scripts: Script[]) {
  const workers: FakeWorker[] = [];
  const r = new WorkerRunner(() => {
    const w = new FakeWorker(scripts[Math.min(workers.length, scripts.length - 1)]);
    workers.push(w);
    return w as unknown as Worker;
  });
  return { r, workers };
}

const ready: Script = (w, m) => {
  if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
};

const done = (id: number): FromWorker => ({
  type: 'done',
  id,
  blob: new Blob([]),
  mime: 'image/png',
  width: 1024,
  height: 1024,
  area: 0.3,
  timings: {},
});

const ctx = (segment: RunContext['segment'] = async () => new Blob([])): RunContext => ({
  segment,
});

async function failure(p: Promise<unknown>): Promise<CutoutError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof CutoutError) return e;
    throw e;
  }
  throw new Error('expected a CutoutError');
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('WorkerRunner', () => {
  it('starts one worker that runs on the hosted segmenter', async () => {
    const { r, workers } = runner([ready]);
    expect(await r.prepare()).toBe('remote');
    expect(r.engine).toBe('remote');
    expect(workers).toHaveLength(1);
    expect(workers[0].sent[0]).toEqual({ type: 'prepare' });
  });

  it("relays the worker's mask request through the run's context and sends the answer back", async () => {
    const mask = new Blob([new Uint8Array([7])], { type: 'image/png' });
    const asked: Blob[] = [];
    const script: Script = (w, m) => {
      if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
      if (m.type === 'run')
        w.reply({ type: 'segment', id: m.id, seq: 5, blob: new Blob(['jpeg']) });
      if (m.type === 'segmented') {
        expect(m).toEqual({ type: 'segmented', seq: 5, blob: mask });
        w.reply({
          ...done(1),
          raw: { blob: new Blob([]), mime: 'image/webp', width: 800, height: 600 },
        } as FromWorker);
      }
    };
    const { r } = runner([script]);
    await r.prepare();
    const result = await r.run(
      new Blob([]),
      {},
      ctx(async (jpeg) => (asked.push(jpeg), mask)),
    );
    expect(asked).toHaveLength(1);
    expect(result.raw).toMatchObject({ mime: 'image/webp', width: 800, height: 600 });
  });

  it("passes the service's error code back to the worker unchanged", async () => {
    const back: ToWorker[] = [];
    const script: Script = (w, m) => {
      if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
      if (m.type === 'run') w.reply({ type: 'segment', id: m.id, seq: 1, blob: new Blob([]) });
      if (m.type === 'segment_failed') {
        back.push(m);
        w.reply({
          type: 'failed',
          id: 1,
          code: m.code,
          message: m.message,
          retryable: m.retryable,
        });
      }
    };
    const { r } = runner([script]);
    await r.prepare();
    const e = await failure(
      r.run(
        new Blob([]),
        {},
        ctx(async () => {
          throw new CutoutError('daily_cap', 'used up', true, 123);
        }),
      ),
    );
    expect(back).toEqual([
      { type: 'segment_failed', seq: 1, code: 'daily_cap', message: 'used up', retryable: true },
    ]);
    expect(e.code).toBe('daily_cap');
  });

  it('sends the stored cut-out with the run', async () => {
    const stored = new Blob(['cut'], { type: 'image/webp' });
    const script: Script = (w, m) => {
      if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
      if (m.type === 'run') w.reply(done(m.id));
    };
    const { r, workers } = runner([script]);
    await r.prepare();
    await r.run(new Blob([]), { run: 1 }, { ...ctx(), stored });
    expect(workers[0].sent[1]).toMatchObject({ type: 'run', id: 1, params: { run: 1 }, stored });
  });

  it('a worker that dies on a picture fails that picture for good, and the next prepare starts afresh', async () => {
    const crashes: Script = (w, m) => {
      if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
      else w.crash('out of memory');
    };
    const { r, workers } = runner([crashes, ready]);
    await r.prepare();
    const e = await failure(r.run(new Blob([]), {}, ctx()));
    expect([e.code, e.retryable]).toEqual(['crashed', false]);
    expect(workers[0].terminated).toBe(true);
    expect(r.engine).toBeNull();
    expect(await r.prepare()).toBe('remote');
    expect(workers).toHaveLength(2);
  });

  it('an answer for a worker that is gone is not sent to the new one', async () => {
    let answer!: (b: Blob) => void;
    const script: Script = (w, m) => {
      if (m.type === 'prepare') w.reply({ type: 'ready', engine: 'remote' });
      if (m.type === 'run') w.reply({ type: 'segment', id: m.id, seq: 1, blob: new Blob([]) });
    };
    const { r, workers } = runner([script, ready]);
    await r.prepare();
    const run = r.run(
      new Blob([]),
      {},
      ctx(() => new Promise<Blob>((resolve) => (answer = resolve))),
    );
    await settle();
    r.dispose();
    await failure(run);
    await r.prepare();
    answer(new Blob([]));
    await settle();
    expect(workers[1].sent.map((m) => m.type)).toEqual(['prepare']);
  });

  it('a worker that dies before it is ready is a passing model_load failure', async () => {
    const dies: Script = (w, m) => {
      if (m.type === 'prepare') w.crash('script error');
    };
    const { r } = runner([dies]);
    const e = await failure(r.prepare());
    expect([e.code, e.retryable]).toEqual(['model_load', true]);
  });

  it('dispose() while the worker starts ends that start, so the caller is not left waiting', async () => {
    // The review of 2026-11-07: a terminated worker sends nothing, so a start it was doing never
    // settled and the queue waited on it until the page was reloaded.
    const never: Script = () => undefined;
    const { r, workers } = runner([never, ready]);
    const load = r.prepare();
    await Promise.resolve();
    r.dispose();
    const e = await failure(load);
    expect([e.code, e.retryable]).toEqual(['model_load', true]);
    expect(workers[0].terminated).toBe(true);
    expect(await r.prepare()).toBe('remote');
    expect(workers).toHaveLength(2);
  });
});

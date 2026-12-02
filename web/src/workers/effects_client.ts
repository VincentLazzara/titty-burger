// The tab's side of the image effects worker (WP-10.64, ADR-0021 §3): one module Web Worker,
// created on first use, shared by the effects editor and the page header and background pickers.
//
// - renderEffectPreview: the effect drawn over the source scaled to `maxSide`, as an ImageBitmap.
//   The latest request wins per (source, maxSide, effect): moving a slider replaces the preview in
//   flight, which rejects with an AbortError, while the effect grid's tiles (one per effect) and
//   the main preview (another size) do not replace each other. An AbortSignal cancels too.
// - bakeEffect: the file to upload, at most 2048 px on the long side, lossless WebP when every pixel
//   round-trips exactly, else PNG, with its SHA-256. Bakes are never replaced, only aborted.
//
// A worker that crashes or stops answering is terminated, and its requests fail with `crashed`;
// the next request starts a new one. A worker with nothing to do for IDLE_MS is ended too (review
// of WP-10.64): it holds up to 96 MB of decoded pictures, which a closed editor no longer needs.
import type { EffectSpec, Rgba } from '@/core/effects/types';
import type { EffectsErrorCode, FromEffects, ToEffects } from './effects_protocol';

/** The longest one request may take before the worker counts as hung. */
export const REQUEST_TIMEOUT_MS = 2 * 60_000;
/** How long a worker with no request waits before it is ended (and its decode cache freed). */
export const IDLE_MS = 60_000;

export class EffectsError extends Error {
  constructor(
    readonly code: EffectsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EffectsError';
  }
}

export interface BakedEffect {
  blob: Blob;
  mime: 'image/webp' | 'image/png';
  width: number;
  height: number;
  sha256: string;
}

const abortError = () =>
  new DOMException('The effect render was aborted or replaced.', 'AbortError');

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  timer: ReturnType<typeof setTimeout>;
  /** The preview slot this request holds (absent for bakes). */
  slot?: string;
  unlisten(): void;
}

export class EffectsClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private nextSource = 1;
  private readonly sources = new WeakMap<Blob, number>();
  private readonly pending = new Map<number, Pending>();
  /** The request holding each preview slot. */
  private readonly slots = new Map<string, number>();
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly create: () => Worker = () =>
      new Worker(new URL('./effects.worker.ts', import.meta.url), {
        type: 'module',
        name: 'saver-effects',
      }),
    private readonly idleMs = IDLE_MS,
  ) {}

  preview(
    source: Blob,
    spec: EffectSpec,
    maxSide: number,
    signal?: AbortSignal,
  ): Promise<ImageBitmap | Rgba> {
    const sourceId = this.sourceId(source);
    const slot = `${sourceId}:${Math.round(maxSide)}:${spec.effect}`;
    const held = this.slots.get(slot);
    if (held !== undefined) this.cancel(held);
    return this.request(source, sourceId, spec, maxSide, false, signal, slot);
  }

  bake(
    source: Blob,
    spec: EffectSpec,
    opts: { maxSide?: number; signal?: AbortSignal } = {},
  ): Promise<BakedEffect> {
    const maxSide = Math.min(2048, opts.maxSide ?? 2048);
    return this.request(source, this.sourceId(source), spec, maxSide, true, opts.signal);
  }

  /** Ends the worker; requests in flight fail with `crashed`. */
  dispose(): void {
    this.reset(new EffectsError('crashed', 'The effects worker stopped.'));
  }

  private sourceId(blob: Blob): number {
    let id = this.sources.get(blob);
    if (id === undefined) {
      id = this.nextSource++;
      this.sources.set(blob, id);
    }
    return id;
  }

  private request<T>(
    blob: Blob,
    source: number,
    spec: EffectSpec,
    maxSide: number,
    bake: boolean,
    signal?: AbortSignal,
    slot?: string,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    const worker = this.ensure();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => this.cancel(id);
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(
        () => this.reset(new EffectsError('crashed', 'The effects worker stopped answering.')),
        REQUEST_TIMEOUT_MS,
      );
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        slot,
        unlisten: () => signal?.removeEventListener('abort', onAbort),
      });
      if (slot) this.slots.set(slot, id);
      worker.postMessage({
        type: 'render',
        id,
        source,
        blob,
        spec,
        maxSide,
        bake,
      } satisfies ToEffects);
    });
  }

  private ensure(): Worker {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.worker) return this.worker;
    const worker = this.create();
    worker.onmessage = (e: MessageEvent<FromEffects>) => this.receive(e.data);
    worker.onerror = (e) => {
      e.preventDefault?.();
      if (this.worker === worker) {
        this.reset(new EffectsError('crashed', `The effects worker failed: ${e.message ?? ''}`));
      }
    };
    this.worker = worker;
    return worker;
  }

  /** Removes request `id` from the books; its settle functions, or undefined if it is gone. */
  private take(id: number): Pending | undefined {
    const p = this.pending.get(id);
    if (!p) return undefined;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.unlisten();
    if (p.slot && this.slots.get(p.slot) === id) this.slots.delete(p.slot);
    if (this.pending.size === 0 && this.worker && !this.idle) {
      this.idle = setTimeout(() => {
        this.idle = null;
        if (this.pending.size === 0) this.reset(new EffectsError('crashed', 'idle'));
      }, this.idleMs);
    }
    return p;
  }

  private cancel(id: number): void {
    const p = this.take(id);
    if (!p) return;
    this.worker?.postMessage({ type: 'cancel', id } satisfies ToEffects);
    p.reject(abortError());
  }

  private receive(m: FromEffects): void {
    const p = this.take(m.id);
    if (!p) {
      // An answer to a request already cancelled: free its bitmap.
      if (m.type === 'preview' && 'bitmap' in m) m.bitmap.close();
      return;
    }
    switch (m.type) {
      case 'preview':
        p.resolve('bitmap' in m ? m.bitmap : { width: m.width, height: m.height, data: m.data });
        break;
      case 'baked':
        p.resolve({
          blob: m.blob,
          mime: m.mime,
          width: m.width,
          height: m.height,
          sha256: m.sha256,
        } satisfies BakedEffect);
        break;
      case 'dropped':
        p.reject(abortError());
        break;
      case 'failed':
        p.reject(new EffectsError(m.code, m.message));
        break;
    }
  }

  private reset(error: EffectsError): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.worker?.terminate();
    this.worker = null;
    for (const id of [...this.pending.keys()]) this.take(id)?.reject(error);
  }
}

let shared: EffectsClient | null = null;
const client = () => (shared ??= new EffectsClient());

/** The effect over `source` scaled to at most `maxSide`, for the screen (see the header). */
export function renderEffectPreview(
  source: Blob,
  spec: EffectSpec,
  maxSide: number,
  signal?: AbortSignal,
): Promise<ImageBitmap | Rgba> {
  return client().preview(source, spec, maxSide, signal);
}

/** The effect version's file (see the header); maxSide defaults to, and is capped at, 2048. */
export function bakeEffect(
  source: Blob,
  spec: EffectSpec,
  opts?: { maxSide?: number; signal?: AbortSignal },
): Promise<BakedEffect> {
  return client().bake(source, spec, opts);
}

/** Ends the shared worker (sign-out); the next request starts a new one. */
export function disposeEffectsWorker(): void {
  shared?.dispose();
  shared = null;
}

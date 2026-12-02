// The library tab's side of the cut-out worker (WP-10.18; WP-10.63, ADR-0021 §2): one module Web
// Worker, created on first need, one cut-out at a time. The worker asks the tab for each mask
// (`segment`): the run's context sends it to the hosted segmenter with the session, which never
// enters the worker, and its answer (or its error code, unchanged) goes back. A worker that crashes
// or hangs is terminated; the next prepare() starts a new one. A worker that dies while it cuts out
// a picture says `crashed`; the queue decides whether that picture is tried again (once) or failed
// for good. dispose() ends a start in progress as a passing model_load failure: a terminated worker
// sends nothing more, so nothing else would settle it.
import type { CutoutRunner, RunContext, RunnerResult } from '@/core/cutouts/queue';
import { CRASH_MESSAGE, CutoutError, LOAD_MESSAGE } from '@/core/cutouts/treatment';
import type { Engine, FromWorker, ToWorker } from './protocol';

/**
 * The longest one cut-out may take: the service call's own limit (data/cutouts.ts
 * CUTOUT_TIMEOUT_MS, 100 s) plus decoding, treatment and encoding.
 */
export const RUN_TIMEOUT_MS = 3 * 60_000;

export class WorkerRunner implements CutoutRunner {
  private worker: Worker | null = null;
  private ready: Promise<Engine> | null = null;
  private nextId = 1;
  private readonly runs = new Map<
    number,
    {
      resolve(r: RunnerResult): void;
      reject(e: unknown): void;
      timer: ReturnType<typeof setTimeout>;
      ctx: RunContext;
    }
  >();
  /** The starts in progress: dispose() ends them (a terminated worker never answers). */
  private readonly booting = new Set<(e: unknown) => void>();
  engine: Engine | null = null;

  constructor(
    private readonly create: () => Worker = () =>
      new Worker(new URL('./cutout.worker.ts', import.meta.url), {
        type: 'module',
        name: 'saver-cutouts',
      }),
  ) {}

  prepare(): Promise<Engine> {
    if (this.ready) return this.ready;
    const ready = this.boot();
    this.ready = ready;
    ready.then(
      (engine) => {
        if (this.ready === ready) this.engine = engine;
      },
      () => {
        if (this.ready === ready) this.ready = null;
      },
    );
    return ready;
  }

  /** A new worker; resolves when it says it is ready. */
  private boot(): Promise<Engine> {
    const worker = this.create();
    this.worker = worker;
    return new Promise<Engine>((resolveBoot, rejectBoot) => {
      let booted = false;
      const resolve = (engine: Engine) => {
        this.booting.delete(reject);
        resolveBoot(engine);
      };
      const reject = (e: unknown) => {
        this.booting.delete(reject);
        rejectBoot(e);
      };
      this.booting.add(reject);
      worker.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'ready') {
          booted = true;
          resolve(m.engine);
        } else if (m.type === 'unavailable') {
          this.drop(worker);
          reject(new CutoutError(m.code, m.message, m.passing));
        } else if (m.type === 'segment') this.segment(worker, m);
        else if (m.type === 'done' || m.type === 'failed') this.settle(m);
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        if (booted) {
          this.reset(new CutoutError('crashed', CRASH_MESSAGE, false));
          return;
        }
        const error = new CutoutError('model_load', `${LOAD_MESSAGE} ${e.message ?? ''}`, true);
        this.drop(worker);
        reject(error);
      };
      worker.postMessage({ type: 'prepare' } satisfies ToWorker);
    });
  }

  run(blob: Blob, params: unknown, ctx: RunContext): Promise<RunnerResult> {
    if (!this.worker || !this.ready) {
      return Promise.reject(new CutoutError('model_load', LOAD_MESSAGE, true));
    }
    const id = this.nextId++;
    return new Promise<RunnerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new CutoutError('inference_failed', 'The cut-out took too long.', true);
        this.reset(error);
      }, RUN_TIMEOUT_MS);
      this.runs.set(id, { resolve, reject, timer, ctx });
      const m: ToWorker = { type: 'run', id, blob, params };
      if (ctx.stored) m.stored = ctx.stored;
      this.send(m);
    });
  }

  /** The worker asks for a mask: the run's context asks the service, the answer goes back. */
  private segment(worker: Worker, m: Extract<FromWorker, { type: 'segment' }>): void {
    const run = this.runs.get(m.id);
    const asked = run
      ? run.ctx.segment(m.blob)
      : Promise.reject(new CutoutError('inference_failed', 'The cut-out stopped.', true));
    asked.then(
      (blob) => {
        // A worker terminated meanwhile is gone; a new one never asked.
        if (this.worker === worker) this.send({ type: 'segmented', seq: m.seq, blob });
      },
      (e: unknown) => {
        if (this.worker !== worker) return;
        const err =
          e instanceof CutoutError
            ? e
            : new CutoutError('service_failed', `The cut-out service failed: ${String(e)}`, true);
        this.send({
          type: 'segment_failed',
          seq: m.seq,
          code: err.code,
          message: err.message.slice(0, 300),
          retryable: err.retryable,
        });
      },
    );
  }

  private settle(m: Extract<FromWorker, { type: 'done' | 'failed' }>): void {
    const run = this.runs.get(m.id);
    if (!run) return;
    this.runs.delete(m.id);
    clearTimeout(run.timer);
    if (m.type === 'done') {
      const r: RunnerResult = {
        blob: m.blob,
        mime: m.mime,
        width: m.width,
        height: m.height,
        area: m.area,
      };
      if (m.raw) r.raw = m.raw;
      run.resolve(r);
    } else {
      run.reject(new CutoutError(m.code, m.message, m.retryable));
    }
  }

  private send(m: ToWorker): void {
    this.worker?.postMessage(m);
  }

  /** Terminates a worker that did not become ready (the current one, if it still is). */
  private drop(worker: Worker): void {
    worker.terminate();
    if (this.worker === worker) this.worker = null;
  }

  /** Terminates the worker; runs in flight fail with `error`. */
  private reset(error?: unknown): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.engine = null;
    for (const run of this.runs.values()) {
      clearTimeout(run.timer);
      run.reject(error ?? new CutoutError('inference_failed', 'The cut-out stopped.', true));
    }
    this.runs.clear();
    for (const reject of [...this.booting]) {
      reject(new CutoutError('model_load', `${LOAD_MESSAGE} (stopped)`, true));
    }
  }

  /** Cut-outs were turned off, or the tab stops: the next prepare starts afresh. */
  dispose(): void {
    this.reset();
  }
}

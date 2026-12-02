// @vitest-environment jsdom
// vitest:shader_canvas (WP-10.27, R-43, R-44): the live layer over Paper Shaders. Without WebGL2
// (probed once) it is the CSS gradient; under reduced motion it mounts at speed 0 and draws one
// frame; at most two canvases are live (the page first, then the newest card) and a third request
// gets a still frame; a live canvas pauses offscreen and in a hidden tab; still frames are drawn
// once per preset, size and scheme and kept (32 at most).
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKDROPS, liveSpeed } from '@/core/page/style';

interface FakeMount {
  preset: string;
  opts: { speed: number; frame: number; maxPixelCount: number; minPixelRatio: number };
  speeds: number[];
  disposed: boolean;
  setSpeed(n: number): void;
  setMaxPixelCount(n: number): void;
  dispose(): void;
}

const paper = vi.hoisted(() => ({
  mounts: [] as FakeMount[],
  snapshots: [] as string[],
}));

vi.mock('./paper', () => ({
  mountPreset: vi.fn(async (_el: HTMLElement, id: string, opts: FakeMount['opts']) => {
    const m: FakeMount = {
      preset: id,
      opts,
      speeds: [],
      disposed: false,
      setSpeed(n) {
        this.speeds.push(n);
      },
      setMaxPixelCount() {},
      dispose() {
        this.disposed = true;
      },
    };
    paper.mounts.push(m);
    return m;
  }),
  snapshot: vi.fn(async (id: string, w: number, h: number) => {
    paper.snapshots.push(`${id}:${w}x${h}`);
    return `data:image/webp;base64,${id}-${w}x${h}`;
  }),
}));

// Imported after the mock.
const { ShaderCanvas } = await import('./ShaderCanvas');
const { resetLookRuntime, liveCount } = await import('./runtime');
const { requestStill, STILL_CACHE_SIZE } = await import('./stills');

let webgl2 = true;
let reduced = false;
let hidden = false;
const observers: { cb: IntersectionObserverCallback; el: Element | null }[] = [];

beforeEach(() => {
  webgl2 = true;
  reduced = false;
  hidden = false;
  paper.mounts.length = 0;
  paper.snapshots.length = 0;
  observers.length = 0;
  resetLookRuntime();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'webgl2' && webgl2
      ? ({ getExtension: () => ({ loseContext() {} }) } as unknown as RenderingContext)
      : null) as typeof HTMLCanvasElement.prototype.getContext);
  window.matchMedia = ((q: string) => ({
    matches: q.includes('reduced-motion') && reduced,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.IntersectionObserver = class {
    constructor(cb: IntersectionObserverCallback) {
      observers.push({ cb, el: null });
    }
    observe(el: Element) {
      observers.at(-1)!.el = el;
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const host = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-shader]')!;

describe('ShaderCanvas', () => {
  it('draws the CSS gradient without WebGL2, probing once', async () => {
    webgl2 = false;
    const { container } = render(
      <>
        <ShaderCanvas preset="sunrise" role="page" />
        <ShaderCanvas preset="tide" role="card" />
      </>,
    );
    const [a, b] = [...container.querySelectorAll<HTMLElement>('[data-shader]')];
    await act(async () => {});
    expect(a.dataset.shader).toBe('css');
    expect(b.dataset.shader).toBe('css');
    expect(a.style.backgroundImage).toContain(
      'linear-gradient(180deg, rgb(255, 228, 211) 0%, rgb(255, 243, 232) 100%)',
    );
    expect(a.style.backgroundColor).not.toBe('');
    expect(paper.mounts).toHaveLength(0);
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(1);
  });

  it('mounts the preset at its calm or slow speed, without pointer effects', async () => {
    const { container, rerender } = render(<ShaderCanvas preset="aurora" role="page" />);
    await waitFor(() => expect(host(container).dataset.shader).toBe('live'));
    expect(paper.mounts[0].preset).toBe('aurora');
    expect(paper.mounts[0].opts.speed).toBe(liveSpeed('aurora', 'calm'));
    rerender(<ShaderCanvas preset="aurora" role="page" motion="slow" />);
    await waitFor(() => expect(paper.mounts[0].speeds.at(-1)).toBe(liveSpeed('aurora', 'slow')));
  });

  it('caps the pixels: 1.6 MP for the page, 0.4 MP for a card, a pixel ratio of 2 at most', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 1600,
      height: 1000,
    } as DOMRect);
    const { container } = render(<ShaderCanvas preset="dusk" role="page" />);
    await waitFor(() => expect(host(container).dataset.shader).toBe('live'));
    expect(paper.mounts[0].opts.maxPixelCount).toBe(1_600_000);
    expect(paper.mounts[0].opts.minPixelRatio).toBe(1);
    cleanup();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 248,
      height: 176,
    } as DOMRect);
    const card = render(<ShaderCanvas preset="dusk" role="card" />);
    await waitFor(() => expect(host(card.container).dataset.shader).toBe('live'));
    // 248 × 176 at a ratio of 2 is under the card's 0.4 MP.
    expect(paper.mounts[1].opts.maxPixelCount).toBe(248 * 176 * 4);
  });

  it('under reduced motion mounts at speed 0 and draws one still frame', async () => {
    reduced = true;
    const { container } = render(<ShaderCanvas preset="sunset" role="page" />);
    await waitFor(() => expect(host(container).dataset.shader).toBe('live'));
    expect(paper.mounts[0].opts.speed).toBe(0);
    expect(paper.mounts[0].opts.frame).toBeGreaterThan(0);
    expect(paper.mounts[0].speeds.every((s) => s === 0)).toBe(true);
    expect(host(container).dataset.still).toBe('');
  });

  it('keeps two canvases live: the page first, then the newest card; a third gets a still', async () => {
    const page = render(<ShaderCanvas preset="dusk" role="page" />);
    const card1 = render(<ShaderCanvas preset="sunrise" role="card" />);
    await waitFor(() => expect(paper.mounts).toHaveLength(2));
    const card2 = render(<ShaderCanvas preset="tide" role="card" />);
    await waitFor(() => expect(host(card2.container).dataset.shader).toBe('live'));
    // The older card gives its canvas up and shows a still frame.
    await waitFor(() => expect(host(card1.container).dataset.shader).toBe('still'));
    expect(host(page.container).dataset.shader).toBe('live');
    expect(liveCount()).toBe(2);
    expect(paper.mounts.find((m) => m.preset === 'sunrise')!.disposed).toBe(true);
    await waitFor(() =>
      expect(host(card1.container).querySelector('img')?.getAttribute('src')).toMatch(
        /^data:image\/webp;base64,sunrise-/,
      ),
    );
    // A third card while the page and a card are live: a still frame, never a third context.
    const card3 = render(<ShaderCanvas preset="meadow" role="card" live={false} />);
    await act(async () => {});
    expect(host(card3.container).dataset.shader).toBe('still');
    expect(paper.mounts.filter((m) => !m.disposed)).toHaveLength(2);
  });

  it('pauses offscreen and in a hidden tab, and plays again', async () => {
    const { container } = render(<ShaderCanvas preset="sakura" role="page" />);
    await waitFor(() => expect(host(container).dataset.shader).toBe('live'));
    const m = paper.mounts[0];
    const speed = liveSpeed('sakura', 'calm');
    const io = observers.find((o) => o.el && host(container).contains(o.el))!;
    act(() =>
      io.cb([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver),
    );
    expect(m.speeds.at(-1)).toBe(0);
    expect(host(container).dataset.paused).toBe('');
    act(() =>
      io.cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver),
    );
    expect(m.speeds.at(-1)).toBe(speed);
    hidden = true;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(m.speeds.at(-1)).toBe(0);
    hidden = false;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(m.speeds.at(-1)).toBe(speed);
  });

  it('disposes its context when it leaves', async () => {
    const { container, unmount } = render(<ShaderCanvas preset="midnight_mesh" role="page" />);
    await waitFor(() => expect(host(container).dataset.shader).toBe('live'));
    unmount();
    expect(paper.mounts[0].disposed).toBe(true);
    expect(liveCount()).toBe(0);
  });

  it('shows the CSS of an unknown preset’s gradient and mounts nothing', async () => {
    const { container } = render(<ShaderCanvas preset="golden_hour" role="page" />);
    await act(async () => {});
    expect(host(container).dataset.shader).toBe('css');
    expect(host(container).style.backgroundColor).toBe(
      // jsdom reports colors as rgb().
      `rgb(${[1, 3, 5].map((i) => parseInt(BACKDROPS.golden_hour.color.slice(i, i + 2), 16)).join(', ')})`,
    );
  });
});

describe('still frames', () => {
  it('are drawn once per preset, size and scheme, and reused', async () => {
    const a = await requestStill('dusk', 248, 176, 'light');
    const b = await requestStill('dusk', 248, 176, 'light');
    expect(a).toBe(b);
    expect(paper.snapshots).toHaveLength(1);
    await requestStill('dusk', 248, 176, 'dark');
    await requestStill('dusk', 96, 64, 'light');
    expect(paper.snapshots).toHaveLength(3);
    // Sizes are bucketed, so a pixel's difference reuses the frame.
    await requestStill('dusk', 247, 175, 'light');
    expect(paper.snapshots).toHaveLength(3);
  });

  it('draw one at a time and keep the newest 32', async () => {
    const ids = Array.from({ length: STILL_CACHE_SIZE + 1 }, (_, i) => 32 + i * 32);
    await Promise.all(ids.map((w) => requestStill('tide', w, 64, 'light')));
    expect(paper.snapshots).toHaveLength(STILL_CACHE_SIZE + 1);
    // The oldest was let go; the newest is kept.
    await requestStill('tide', ids.at(-1)!, 64, 'light');
    expect(paper.snapshots).toHaveLength(STILL_CACHE_SIZE + 1);
    await requestStill('tide', ids[0], 64, 'light');
    expect(paper.snapshots).toHaveLength(STILL_CACHE_SIZE + 2);
  });

  it('are not drawn without WebGL2', async () => {
    webgl2 = false;
    expect(await requestStill('sunset', 248, 176, 'light')).toBeNull();
    expect(paper.snapshots).toHaveLength(0);
  });
});

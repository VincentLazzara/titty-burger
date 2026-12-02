// A live backdrop (WP-10.27, R-43, R-44): a gradient of core/page/style brought to life by Paper
// Shaders, over its own CSS gradient so nothing jumps while it loads or when it cannot run.
//
// - Without WebGL2 (probed once) it stays the CSS gradient: Paper's ShaderMount would throw.
// - It asks the budget for a canvas (two at most: the page first, then the newest card); without
//   one it shows a still frame of the shader (stills.ts), drawn once and cached.
// - Under prefers-reduced-motion it mounts at speed 0: one still frame.
// - It pauses offscreen (IntersectionObserver) and in a hidden tab (visibilitychange), on top of
//   Paper's own pausing, and caps its pixels (page 1.6 MP, card 0.4 MP, pixel ratio ≤ 2).
// - Paper's code is a chunk of its own (./paper), loaded with the first live canvas.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  BACKDROPS,
  DEFAULT_STYLE,
  LIVE_PRESETS,
  backdropCss,
  liveSpeed,
  type LiveMotion,
} from '@/core/page/style';
import { cn } from '@/lib/cn';
import type { LiveMount } from './paper';
import { claimLive, type LiveRole } from './runtime';
import { useReducedMotionPref, useScheme } from './scheme';
import { STILL_FRAME, useStill } from './stills';
import { hasWebGL2, loadPaper, markWebGLBroken } from './webgl';
import '@/styles/looks.css';

/** The most pixels a canvas draws (R-44). */
export const PIXEL_CAPS: Record<LiveRole, number> = {
  page: 1_600_000,
  card: 400_000,
  swatch: 400_000,
};
/** The size a still is drawn at when the element has none yet. */
const DEFAULT_SIZE: Record<LiveRole, [number, number]> = {
  page: [1280, 800],
  card: [248, 176],
  swatch: [160, 120],
};

export interface ShaderCanvasProps {
  /** A gradient id with a live preset (LIVE_PRESETS); any other draws its CSS. */
  preset: string;
  motion?: LiveMotion;
  role: LiveRole;
  /** false: a still frame only, never a canvas (other Home cards, gallery swatches at rest). */
  live?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** The gradient's own CSS: what shows under the canvas, and instead of it. */
function gradientCss(id: string): CSSProperties {
  const def = BACKDROPS[id];
  if (!def) return {};
  return backdropCss({
    ...DEFAULT_STYLE,
    backdrop: { kind: def.kind, value: id, mode: 'immersive', blur: 0 },
  }) as CSSProperties;
}

export function ShaderCanvas({
  preset,
  motion = 'calm',
  role,
  live = true,
  className,
  style,
}: ShaderCanvasProps) {
  const reduced = useReducedMotionPref();
  const scheme = useScheme();
  const host = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const mountRef = useRef<LiveMount | null>(null);
  const [failed, setFailed] = useState(false);
  const can = !!LIVE_PRESETS[preset] && hasWebGL2() && !failed;
  const [granted, setGranted] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(true);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const [size, setSize] = useState<[number, number]>(DEFAULT_SIZE[role]);
  const css = useMemo(() => gradientCss(preset), [preset]);

  // A canvas from the budget, while this one wants to be live.
  useEffect(() => {
    if (!can || !live) {
      setGranted(false);
      return;
    }
    return claimLive(role, setGranted);
  }, [can, live, role]);

  // The element's size: for the pixel cap and the still frame.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0)
        setSize((s) =>
          s[0] === Math.round(r.width) && s[1] === Math.round(r.height)
            ? s
            : [Math.round(r.width), Math.round(r.height)],
        );
    };
    read();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Offscreen and hidden-tab pauses, our own on top of Paper's.
  useEffect(() => {
    const el = host.current;
    if (!el || !granted) return;
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true));
      io.observe(el);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      io?.disconnect();
    };
  }, [granted]);

  const pixels = Math.min(PIXEL_CAPS[role], Math.max(1, Math.round(size[0] * size[1] * 4)));
  const speed = reduced || !visible || hidden ? 0 : liveSpeed(preset, motion);
  const speedNow = useRef(speed);
  speedNow.current = speed;
  const pixelsNow = useRef(pixels);
  pixelsNow.current = pixels;

  // The live mount: made when the canvas is granted, disposed when it is taken back or leaves.
  useEffect(() => {
    const el = target.current;
    if (!granted || !el) return;
    let cancelled = false;
    let mount: LiveMount | null = null;
    loadPaper()
      .then((paper) =>
        paper.mountPreset(el, preset, {
          speed: speedNow.current,
          frame: STILL_FRAME,
          maxPixelCount: pixelsNow.current,
          minPixelRatio: 1,
        }),
      )
      .then((m) => {
        if (cancelled) {
          m.dispose();
          return;
        }
        mount = m;
        mountRef.current = m;
        setMounted(true);
      })
      .catch(() => {
        if (cancelled) return;
        markWebGLBroken();
        setFailed(true);
      });
    return () => {
      cancelled = true;
      mount?.dispose();
      mountRef.current = null;
      setMounted(false);
      // Paper leaves its canvas in the element.
      el.replaceChildren();
    };
  }, [granted, preset]);

  useEffect(() => {
    if (mounted) mountRef.current?.setSpeed(speed);
  }, [mounted, speed]);
  useEffect(() => {
    if (mounted) mountRef.current?.setMaxPixelCount(pixels);
  }, [mounted, pixels]);

  const mode = !can ? 'css' : granted ? 'live' : 'still';
  const still = useStill(mode === 'still' ? preset : null, size[0], size[1], scheme);
  return (
    <div
      ref={host}
      className={cn('shader-canvas', className)}
      style={{ ...css, ...style }}
      aria-hidden
      data-shader={mode}
      data-preset={preset}
      data-ready={mode === 'live' ? (mounted ? '' : undefined) : still ? '' : undefined}
      data-paused={mode === 'live' && speed === 0 && !reduced ? '' : undefined}
      data-still={mode === 'live' && reduced ? '' : undefined}
    >
      {mode === 'still' && still && <img className="shader-canvas-still" src={still} alt="" />}
      {mode === 'live' && <div ref={target} className="shader-canvas-live" />}
    </div>
  );
}

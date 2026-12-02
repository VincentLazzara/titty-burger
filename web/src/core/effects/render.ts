// The image effects engine (WP-10.64, ADR-0021 §3): pure, deterministic functions from RGBA to
// RGBA, ported from the approved mockup's reference canvas (Design artifact "Image Effects Editor",
// EffectImage.dc.html). No DOM and no canvas: the effects worker (workers/effects.worker.ts) runs
// it for previews and bakes, and Node runs it for the pinned output hashes (effects.test.ts).
//
// Where this departs from the mockup, and why:
// - Sizes are pixels at a 1000 px long side (REF_SIDE) times k = longSide / REF_SIDE, never below
//   1 px (the mockup scaled by devicePixelRatio). Noise is hashed in that same 1000 px space, so a
//   600 px preview and its 2048 px bake have grain of the same relative size.
// - A pixel whose tone is paper gets no ink: the mockup's anti-aliasing left a faint dot at every
//   halftone cell centre on white, and its riso dot grain and ink-bleed noise put specks on
//   blank paper. Dot, line and square coverage is also capped at the mark's own area.
// - Dither and ASCII average each block (cell) instead of reading its centre pixel, so a preview
//   and a bake of different sizes pick the same levels and characters.
// - ASCII draws a built-in 8 × 8 bitmap glyph per character (glyphs.ts), with exact area
//   anti-aliasing, instead of canvas text.
// - Transparent source pixels (a raw cut-out) are composited onto the source colour that becomes
//   paper: white, or black for CRT, for ASCII on dark paper and for an inverted bitmap.
import { EFFECTS, effectDef } from './registry';
import { GLYPHS, GLYPH_SIZE, RAMP } from './glyphs';
import {
  REF_SIDE,
  type EffectDef,
  type EffectId,
  type EffectParams,
  type EffectSpec,
  type Rgba,
} from './types';

type Rgb = readonly [number, number, number];

/** `#rgb` or `#rrggbb` (the `#` optional), else null. */
export function parseHex(v: unknown): Rgb | null {
  if (typeof v !== 'string') return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * The parameters an effect draws with: its preset's (the spec's, else the effect's first), with
 * every key the spec sets on top. A key the spec leaves out takes the preset's value.
 */
export function effectParams(spec: EffectSpec): EffectParams {
  const def = effectDef(spec.effect);
  const preset = presetOf(def, spec.preset);
  const out: EffectParams = { ...preset };
  for (const [key, v] of Object.entries(spec.params ?? {})) if (v !== undefined) out[key] = v;
  return out;
}

const presetOf = (def: EffectDef, id: string | null): EffectParams =>
  ((id && def.presets.find((p) => p.id === id)) || def.presets[0]!).params;

/** Every range control's limits by key, across effects: a key an effect has no control for. */
const RANGES = new Map<string, [number, number]>();
for (const def of EFFECTS) {
  for (const c of def.controls) {
    if (c.kind !== 'range') continue;
    const r = RANGES.get(c.key);
    RANGES.set(c.key, r ? [Math.min(r[0], c.min), Math.max(r[1], c.max)] : [c.min, c.max]);
  }
}

const toNum = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * Reads params defensively: `edit_params` is stored data, so an out-of-range number is clamped to
 * its control's range (an absurd cell size would also make a render very slow), and a value of the
 * wrong type falls back to the preset's.
 */
class Reader {
  constructor(
    private readonly def: EffectDef,
    private readonly p: EffectParams,
    private readonly preset: EffectParams,
  ) {}

  num(key: string, fallback: number): number {
    let n = toNum(this.p[key]) ?? toNum(this.preset[key]) ?? fallback;
    const own = this.def.controls.find((c) => c.key === key && c.kind === 'range');
    const range =
      own && own.kind === 'range' ? ([own.min, own.max] as [number, number]) : RANGES.get(key);
    if (range) n = Math.min(range[1], Math.max(range[0], n));
    return n;
  }

  choice<T extends string>(key: string, options: readonly T[]): T {
    const v = this.p[key];
    if (typeof v === 'string' && (options as readonly string[]).includes(v)) return v as T;
    const d = this.preset[key];
    if (typeof d === 'string' && (options as readonly string[]).includes(d)) return d as T;
    return options[0]!;
  }

  flag(key: string): boolean {
    const v = this.p[key];
    return typeof v === 'boolean' ? v : this.preset[key] === true;
  }

  /** 1–4 inks; invalid colours are dropped, and none left means the preset's. */
  inks(): Rgb[] {
    const pick = (v: unknown) =>
      Array.isArray(v)
        ? v
            .map(parseHex)
            .filter((c): c is Rgb => c !== null)
            .slice(0, 4)
        : [];
    const own = pick(this.p.inks);
    if (own.length) return own;
    const preset = pick(this.preset.inks);
    return preset.length ? preset : [[27, 27, 27]];
  }

  paper(): Rgb {
    return parseHex(this.p.paper) ?? parseHex(this.preset.paper) ?? [255, 255, 255];
  }

  /** A colour or null (none): CRT's `tint`. */
  colorOrNull(key: string): Rgb | null {
    const v = this.p[key];
    if (v === null) return null;
    return parseHex(v) ?? parseHex(this.preset[key]);
  }
}

// ---- shared helpers ----

/** An integer hash to [0, 1) (the mockup's), so the noise is the same on every run. */
function rnd(x: number, y: number, s: number): number {
  let h =
    (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 982451653)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Each pixel's coordinate in REF_SIDE space, where the noise is hashed. */
function noiseCoords(n: number, inv: number): Int32Array {
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(i * inv);
  return out;
}

const luma = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/** The source with transparency composited onto `bg` (0 or 255), every pixel opaque. */
function flatten(src: Rgba, bg: number): Uint8ClampedArray {
  const d = src.data;
  let opaque = true;
  for (let j = 3; j < d.length; j += 4) {
    if (d[j] !== 255) {
      opaque = false;
      break;
    }
  }
  if (opaque) return d;
  const out = new Uint8ClampedArray(d.length);
  for (let j = 0; j < d.length; j += 4) {
    const a = d[j + 3]!;
    const b = bg * (255 - a);
    out[j] = (d[j]! * a + b) / 255;
    out[j + 1] = (d[j + 1]! * a + b) / 255;
    out[j + 2] = (d[j + 2]! * a + b) / 255;
    out[j + 3] = 255;
  }
  return out;
}

/** Luminance 0–1 after contrast and brightness. */
function luminance(
  d: Uint8ClampedArray,
  n: number,
  contrast: number,
  bright: number,
): Float32Array {
  const L = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let l = (0.299 * d[j]! + 0.587 * d[j + 1]! + 0.114 * d[j + 2]!) / 255;
    l = (l - 0.5) * contrast + 0.5 + bright;
    L[i] = l < 0 ? 0 : l > 1 ? 1 : l;
  }
  return L;
}

/** A box blur of radius r, edges clamped, in two separable sliding-window passes. */
function blur(S: Float32Array, W: number, H: number, r: number): Float32Array {
  const T = new Float32Array(W * H);
  const O = new Float32Array(W * H);
  const w = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += S[row + Math.min(W - 1, Math.max(0, x))]!;
    for (let x = 0; x < W; x++) {
      T[row + x] = acc / w;
      acc += S[row + Math.min(W - 1, x + r + 1)]! - S[row + Math.max(0, x - r)]!;
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += T[Math.min(H - 1, Math.max(0, y)) * W + x]!;
    for (let y = 0; y < H; y++) {
      O[y * W + x] = acc / w;
      acc += T[Math.min(H - 1, y + r + 1) * W + x]! - T[Math.max(0, y - r) * W + x]!;
    }
  }
  return O;
}

const bayers = new Map<number, { m: Float32Array; size: number }>();
function bayer(n: number): { m: Float32Array; size: number } {
  const hit = bayers.get(n);
  if (hit) return hit;
  let m = [0];
  let size = 1;
  while (size < n) {
    const s2 = size * 2;
    const nm = new Array<number>(s2 * s2);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = m[y * size + x]! * 4;
        nm[y * s2 + x] = v;
        nm[y * s2 + x + size] = v + 2;
        nm[(y + size) * s2 + x] = v + 3;
        nm[(y + size) * s2 + x + size] = v + 1;
      }
    }
    m = nm;
    size = s2;
  }
  const out = { m: Float32Array.from(m, (v) => (v + 0.5) / (size * size)), size };
  bayers.set(n, out);
  return out;
}

interface Ctx {
  d: Uint8ClampedArray;
  W: number;
  H: number;
  /** longSide / REF_SIDE. */
  k: number;
  /** Noise coordinates per column and row. */
  NX: Int32Array;
  NY: Int32Array;
  p: Reader;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ---- the effects ----

function halftone(c: Ctx, noisy: boolean): Uint8ClampedArray {
  const { d, W, H, k, NX, NY, p } = c;
  const L = luminance(d, W * H, p.num('contrast', 1), p.num('brightness', 0));
  const out = new Uint8ClampedArray(W * H * 4);
  const ink = p.inks()[0]!;
  const pap = p.paper();
  const cell = Math.max(2, p.num('cell', 8) * k);
  const a = (p.num('angle', noisy ? 45 : 0) * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const shape = noisy ? 'dot' : p.choice('shape', ['dot', 'line', 'square'] as const);
  const grain = noisy ? p.num('grain', 0.6) : 0;
  const tex = noisy ? 0.05 * grain + 0.02 : 0.025;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const ny = NY[y]!;
    for (let x = 0; x < W; x++, o += 4) {
      const nx = NX[x]!;
      const u = x * ca + y * sa;
      const v = -x * sa + y * ca;
      const cv = (Math.floor(v / cell) + 0.5) * cell;
      const cu = shape === 'line' ? u : (Math.floor(u / cell) + 0.5) * cell;
      let X = Math.round(cu * ca - cv * sa);
      let Y = Math.round(cu * sa + cv * ca);
      X = X < 0 ? 0 : X >= W ? W - 1 : X;
      Y = Y < 0 ? 0 : Y >= H ? H - 1 : Y;
      const dk = 1 - L[Y * W + X]!;
      let cov = 0;
      if (dk > 0) {
        if (shape === 'line') {
          const t = dk * cell;
          cov = Math.min(t, clamp01(t * 0.5 - Math.abs(v - cv) + 0.5));
        } else if (shape === 'square') {
          const s = Math.sqrt(dk) * cell;
          const du = Math.abs(u - cu);
          const dv = Math.abs(v - cv);
          cov = Math.min(s * s, clamp01(s * 0.5 - (du > dv ? du : dv) + 0.5));
        } else {
          let r = Math.sqrt(dk) * cell * 0.7071;
          if (noisy) r += (rnd(nx, ny, 7) - 0.5) * grain * cell * 0.9 * (Math.sqrt(dk) + 0.12);
          const du = u - cu;
          const dv = v - cv;
          cov =
            r > 0 ? Math.min(Math.PI * r * r, clamp01(r - Math.sqrt(du * du + dv * dv) + 0.5)) : 0;
        }
        if (noisy && rnd(nx, ny, 11) < dk * dk * grain * 0.22) cov = 1;
      }
      const t = (1 - rnd(nx >> 1, ny >> 1, 3) * tex) * (1 - cov);
      out[o] = pap[0] * t + ink[0] * cov;
      out[o + 1] = pap[1] * t + ink[1] * cov;
      out[o + 2] = pap[2] * t + ink[2] * cov;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Overprint's screen angles, one per ink (the mockup's: 15°, 75°, 0°, 45°). */
const SCREEN_ANGLES = [15, 75, 0, 45];

/** Riso and overprint: inks multiplied onto paper, each offset (misregistration) and screened. */
function inkLayers(c: Ctx, forceDots: boolean): Uint8ClampedArray {
  const { d, W, H, k, NX, NY, p } = c;
  const n = W * H;
  const inks = p.inks();
  const N = inks.length;
  const pap = p.paper();
  const con = p.num('contrast', 1);
  const bright = p.num('brightness', 0);
  // Each channel's darkness, 0–255 (a byte per channel keeps a 2048 px image at 12 MB).
  const D = new Uint8ClampedArray(n * 3);
  for (let i = 0, j = 0, q = 0; i < n; i++, j += 4, q += 3) {
    for (let ch = 0; ch < 3; ch++) {
      const v = (d[j + ch]! / 255 - 0.5) * con + 0.5 + bright;
      D[q + ch] = (1 - clamp01(v)) * 255;
    }
  }
  // Absorbance per ink and channel; the tone an ink takes is the image's darkness projected on it.
  const A = inks.map((rgb) => rgb.map((v) => 1 - v / 255));
  const S = A.map((a) => Math.max(0.0001, a[0]! + a[1]! + a[2]!) * 255);
  const m = p.num('misreg', 0) * k;
  const offs = [
    [0, 0],
    [m, m * 0.55],
    [-m * 0.6, m * 0.9],
    [m * 0.8, -m * 0.7],
  ];
  const dots = forceDots || p.choice('screen', ['grain', 'dots'] as const) === 'dots';
  const cell = Math.max(1, p.num('cell', 2) * k);
  const grain = p.num('grain', 0.4);
  const trig = SCREEN_ANGLES.map((deg) => [
    Math.cos((deg * Math.PI) / 180),
    Math.sin((deg * Math.PI) / 180),
  ]);
  const pr = pap[0] / 255;
  const pg = pap[1] / 255;
  const pb = pap[2] / 255;
  const out = new Uint8ClampedArray(n * 4);
  let o = 0;
  for (let y = 0; y < H; y++) {
    const ny = NY[y]!;
    for (let x = 0; x < W; x++, o += 4) {
      const nx = NX[x]!;
      const tex = 1 - rnd(nx >> 1, ny >> 1, 5) * 0.04;
      let r = pr * tex;
      let g = pg * tex;
      let bl = pb * tex;
      for (let i = 0; i < N; i++) {
        const sx = x - offs[i]![0]!;
        const sy = y - offs[i]![1]!;
        const a = A[i]!;
        let cov: number;
        if (dots) {
          const ca = trig[i]![0]!;
          const sa = trig[i]![1]!;
          const u = sx * ca + sy * sa;
          const v = -sx * sa + sy * ca;
          const cu = (Math.floor(u / cell) + 0.5) * cell;
          const cv = (Math.floor(v / cell) + 0.5) * cell;
          let X = Math.round(cu * ca - cv * sa);
          let Y = Math.round(cu * sa + cv * ca);
          X = X < 0 ? 0 : X >= W ? W - 1 : X;
          Y = Y < 0 ? 0 : Y >= H ? H - 1 : Y;
          const q = (Y * W + X) * 3;
          let tone = (D[q]! * a[0]! + D[q + 1]! * a[1]! + D[q + 2]! * a[2]!) / S[i]!;
          if (tone <= 0) continue;
          tone += (rnd(nx, ny, i + 20) - 0.5) * grain * 0.3 * Math.min(1, tone * 8);
          const rad = Math.sqrt(Math.max(0, tone)) * cell * 0.7071;
          const du = u - cu;
          const dv = v - cv;
          cov = Math.min(Math.PI * rad * rad, rad - Math.sqrt(du * du + dv * dv) + 0.5);
        } else {
          let X = Math.round(sx);
          let Y = Math.round(sy);
          X = X < 0 ? 0 : X >= W ? W - 1 : X;
          Y = Y < 0 ? 0 : Y >= H ? H - 1 : Y;
          const q = (Y * W + X) * 3;
          const tone = (D[q]! * a[0]! + D[q + 1]! * a[1]! + D[q + 2]! * a[2]!) / S[i]!;
          if (tone <= 0) continue;
          const t = rnd(Math.floor(x / cell), Math.floor(y / cell), i + 30);
          cov =
            ((tone - t) * 6 + 0.5 + (rnd(nx, ny, i + 40) - 0.5) * grain * 0.8) *
            Math.min(1, tone * 8);
        }
        cov = cov < 0 ? 0 : cov > 1 ? 1 : cov;
        r *= 1 - cov * a[0]!;
        g *= 1 - cov * a[1]!;
        bl *= 1 - cov * a[2]!;
      }
      out[o] = r * 255;
      out[o + 1] = g * 255;
      out[o + 2] = bl * 255;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Dither (ordered or error diffusion) and bitmap (a threshold) onto inks + paper by luminance. */
function dither(c: Ctx, bitmap: boolean): Uint8ClampedArray {
  const { d, W, H, k, p } = c;
  const s = Math.max(1, Math.round(p.num('scale', 2) * k));
  const gw = Math.ceil(W / s);
  const gh = Math.ceil(H / s);
  const L = luminance(d, W * H, p.num('contrast', 1), p.num('brightness', 0));
  // The mean of each s × s block (edge blocks are smaller).
  const sum = new Float64Array(gw * gh);
  const count = new Uint32Array(gw * gh);
  for (let y = 0; y < H; y++) {
    const row = ((y / s) | 0) * gw;
    for (let x = 0; x < W; x++) {
      const g = row + ((x / s) | 0);
      sum[g]! += L[y * W + x]!;
      count[g]!++;
    }
  }
  const G = new Float32Array(gw * gh);
  for (let i = 0; i < G.length; i++) G[i] = sum[i]! / count[i]!;

  const pal = [...p.inks(), p.paper()].sort((a, b) => luma(a) - luma(b));
  const N = pal.length;
  const idx = new Uint8Array(gw * gh);
  const method = p.choice('method', ['bayer4', 'bayer8', 'floyd', 'atkinson'] as const);
  if (bitmap) {
    const th = p.num('threshold', 0.5);
    const inv = p.flag('invert');
    for (let i = 0; i < idx.length; i++) idx[i] = G[i]! > th !== inv ? N - 1 : 0;
  } else if (method === 'floyd' || method === 'atkinson') {
    const E = G;
    const add = (x: number, y: number, v: number) => {
      if (x >= 0 && x < gw && y < gh) E[y * gw + x]! += v;
    };
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        const v = E[i]!;
        let q = Math.round(v * (N - 1));
        q = q < 0 ? 0 : q > N - 1 ? N - 1 : q;
        idx[i] = q;
        const err = v - q / (N - 1);
        if (method === 'floyd') {
          add(gx + 1, gy, (err * 7) / 16);
          add(gx - 1, gy + 1, (err * 3) / 16);
          add(gx, gy + 1, (err * 5) / 16);
          add(gx + 1, gy + 1, err / 16);
        } else {
          const e = err / 8;
          add(gx + 1, gy, e);
          add(gx + 2, gy, e);
          add(gx - 1, gy + 1, e);
          add(gx, gy + 1, e);
          add(gx + 1, gy + 1, e);
          add(gx, gy + 2, e);
        }
      }
    }
  } else {
    const B = bayer(method === 'bayer8' ? 8 : 4);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        const f = G[i]! * (N - 1);
        const base = Math.floor(f);
        const q = base + (f - base > B.m[(gy % B.size) * B.size + (gx % B.size)]! ? 1 : 0);
        idx[i] = q < 0 ? 0 : q > N - 1 ? N - 1 : q;
      }
    }
  }
  const out = new Uint8ClampedArray(W * H * 4);
  let o = 0;
  for (let y = 0; y < H; y++) {
    const row = ((y / s) | 0) * gw;
    for (let x = 0; x < W; x++, o += 4) {
      const col = pal[idx[row + ((x / s) | 0)]!]!;
      out[o] = col[0];
      out[o + 1] = col[1];
      out[o + 2] = col[2];
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Ink bleed: the darkness blurred twice, cut at a level, with rough edges and a faint halo. */
function bleed(c: Ctx): Uint8ClampedArray {
  const { d, W, H, k, NX, NY, p } = c;
  const n = W * H;
  const L = luminance(d, n, p.num('contrast', 1), p.num('brightness', 0));
  const D = new Float32Array(n);
  for (let i = 0; i < n; i++) D[i] = 1 - L[i]!;
  const r = Math.max(1, Math.round(p.num('spread', 3) * k));
  const B = blur(blur(D, W, H, r), W, H, r);
  const cut = 1 - p.num('amount', 0.5);
  const rough = p.num('rough', 0.5);
  const ink = p.inks()[0]!;
  const pap = p.paper();
  const out = new Uint8ClampedArray(n * 4);
  let o = 0;
  for (let y = 0; y < H; y++) {
    const ny = NY[y]!;
    for (let x = 0; x < W; x++, o += 4) {
      const nx = NX[x]!;
      const b = B[y * W + x]!;
      let cov = 0;
      // Sliding sums leave float residue: below 1e-4 there is no ink within reach.
      if (b > 1e-4) {
        const val =
          b +
          (rnd(nx, ny, 9) - 0.5) * rough * 0.25 +
          (rnd(nx >> 2, ny >> 2, 10) - 0.5) * rough * 0.2;
        cov = clamp01((val - cut) * 14 + 0.5);
        const halo = clamp01((b - cut + 0.12) * 3) * 0.22;
        if (halo > cov) cov = halo;
      }
      const t = (1 - rnd(nx >> 1, ny >> 1, 3) * 0.04) * (1 - cov);
      out[o] = pap[0] * t + ink[0] * cov;
      out[o + 1] = pap[1] * t + ink[1] * cov;
      out[o + 2] = pap[2] * t + ink[2] * cov;
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * The glyph-pixel spans one output pixel covers along an axis: for each pixel, the global glyph
 * columns (cell × 8 + column) it overlaps and by how much (0–1 of a glyph pixel).
 */
function spans(
  size: number,
  cell: number,
): { start: Int32Array; idx: Int32Array; w: Float32Array } {
  const g = GLYPH_SIZE / cell;
  const start = new Int32Array(size + 1);
  const idx: number[] = [];
  const w: number[] = [];
  for (let x = 0; x < size; x++) {
    start[x] = idx.length;
    const u0 = x * g;
    const u1 = (x + 1) * g;
    for (let U = Math.floor(u0); U < u1; U++) {
      const ww = Math.min(u1, U + 1) - Math.max(u0, U);
      if (ww <= 0) continue;
      idx.push(U);
      w.push(ww);
    }
  }
  start[size] = idx.length;
  return { start, idx: Int32Array.from(idx), w: Float32Array.from(w) };
}

/** ASCII: one ramp character per cell, in the ink or the cell's own colour, on paper. */
function ascii(c: Ctx, darkPaper: boolean): Uint8ClampedArray {
  const { d, W, H, k, p } = c;
  const n = W * H;
  const cell = Math.max(4, p.num('cell', 9) * k);
  const L = luminance(d, n, p.num('contrast', 1), p.num('brightness', 0));
  const pap = p.paper();
  const ink = p.inks()[0]!;
  const useSrc = p.choice('color', ['ink', 'source'] as const) === 'source';
  const gw = Math.ceil(W / cell);
  const gh = Math.ceil(H / cell);
  // Each cell's mean tone and colour.
  const cellX = new Int32Array(W);
  for (let x = 0; x < W; x++) cellX[x] = Math.min(gw - 1, Math.floor(x / cell));
  const sum = new Float64Array(gw * gh * 4);
  const counts = new Uint32Array(gw * gh);
  for (let y = 0; y < H; y++) {
    const row = Math.min(gh - 1, Math.floor(y / cell)) * gw;
    for (let x = 0; x < W; x++) {
      const g = (row + cellX[x]!) * 4;
      const i = y * W + x;
      const j = i * 4;
      sum[g]! += L[i]!;
      sum[g + 1]! += d[j]!;
      sum[g + 2]! += d[j + 1]!;
      sum[g + 3]! += d[j + 2]!;
      counts[g >> 2]!++;
    }
  }
  const chars = new Uint8Array(gw * gh);
  const colors = new Float32Array(gw * gh * 3);
  for (let g = 0; g < gw * gh; g++) {
    const cnt = counts[g]! || 1;
    const l = sum[g * 4]! / cnt;
    const v = darkPaper ? l : 1 - l;
    chars[g] = Math.min(RAMP.length - 1, Math.floor(v * RAMP.length));
    colors[g * 3] = useSrc ? sum[g * 4 + 1]! / cnt : ink[0];
    colors[g * 3 + 1] = useSrc ? sum[g * 4 + 2]! / cnt : ink[1];
    colors[g * 3 + 2] = useSrc ? sum[g * 4 + 3]! / cnt : ink[2];
  }
  const sx = spans(W, cell);
  const sy = spans(H, cell);
  const area = (GLYPH_SIZE / cell) ** 2;
  const maxCol = gw * GLYPH_SIZE - 1;
  const maxRow = gh * GLYPH_SIZE - 1;
  const out = new Uint8ClampedArray(n * 4);
  let o = 0;
  for (let y = 0; y < H; y++) {
    const y0 = sy.start[y]!;
    const y1 = sy.start[y + 1]!;
    for (let x = 0; x < W; x++, o += 4) {
      const x0 = sx.start[x]!;
      const x1 = sx.start[x + 1]!;
      let cov = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let a = y0; a < y1; a++) {
        const V = Math.min(maxRow, sy.idx[a]!);
        const wy = sy.w[a]!;
        const crow = (V >> 3) * gw;
        const gr = V & 7;
        for (let e = x0; e < x1; e++) {
          const U = Math.min(maxCol, sx.idx[e]!);
          const cidx = crow + (U >> 3);
          const ch = chars[cidx]!;
          if (ch === 0) continue;
          if (((GLYPHS[ch]![gr]! >> (7 - (U & 7))) & 1) === 0) continue;
          const w = wy * sx.w[e]!;
          cov += w;
          r += w * colors[cidx * 3]!;
          g += w * colors[cidx * 3 + 1]!;
          b += w * colors[cidx * 3 + 2]!;
        }
      }
      cov /= area;
      const rest = 1 - cov;
      const scale = 1 / area;
      out[o] = pap[0] * rest + r * scale;
      out[o + 1] = pap[1] * rest + g * scale;
      out[o + 2] = pap[2] * rest + b * scale;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** CRT: an RGB triad grid (or a tinted monochrome), scanlines, glow and a vignette. */
function crt(c: Ctx): Uint8ClampedArray {
  const { d, W, H, k, p } = c;
  const n = W * H;
  const cs = Math.max(3, Math.round(p.num('cell', 4) * k));
  const con = p.num('contrast', 1.1);
  const tint = p.colorOrNull('tint');
  const scan = p.num('scan', 0.5);
  const glow = p.num('glow', 0.4);
  const R = new Float32Array(n);
  const G = new Float32Array(n);
  const B = new Float32Array(n);
  const boost = tint ? 1.15 : 1.45;
  const lo = 0.16;
  const scanFrom = cs * 0.7;
  // Each column's share of the red, green and blue phosphor bands (thirds of a cell). The mockup
  // gave each column one whole band, so a cell of 4 px had two red columns and white came out pink.
  const band = new Float32Array(cs * 3);
  for (let xc = 0; xc < cs; xc++) {
    for (let b = 0; b < 3; b++) {
      const ov = Math.min(xc + 1, ((b + 1) * cs) / 3) - Math.max(xc, (b * cs) / 3);
      band[xc * 3 + b] = lo + (1 - lo) * Math.max(0, ov);
    }
  }
  for (let y = 0; y < H; y++) {
    const cy = Math.min(H - 1, Math.floor(y / cs) * cs + (cs >> 1));
    // The dark band is the last 30% of each cell, weighted by how much of this row it covers:
    // the mockup's whole-row test drew no scanlines at all in a 3 px cell (a small preview).
    const yc = y % cs;
    const dark = Math.max(0, Math.min(yc + 1, cs) - Math.max(yc, scanFrom));
    const sc = (1 - scan * dark) * boost;
    for (let x = 0; x < W; x++) {
      const cx = Math.min(W - 1, Math.floor(x / cs) * cs + (cs >> 1));
      const j = (cy * W + cx) * 4;
      let r = (d[j]! / 255 - 0.5) * con + 0.5;
      let g = (d[j + 1]! / 255 - 0.5) * con + 0.5;
      let b = (d[j + 2]! / 255 - 0.5) * con + 0.5;
      let mr = 1;
      let mg = 1;
      let mb = 1;
      if (tint) {
        const l = r * 0.299 + g * 0.587 + b * 0.114;
        r = (l * tint[0]) / 255;
        g = (l * tint[1]) / 255;
        b = (l * tint[2]) / 255;
      } else {
        const bi = (x % cs) * 3;
        mr = band[bi]!;
        mg = band[bi + 1]!;
        mb = band[bi + 2]!;
      }
      const i = y * W + x;
      R[i] = Math.max(0, r) * mr * sc;
      G[i] = Math.max(0, g) * mg * sc;
      B[i] = Math.max(0, b) * mb * sc;
    }
  }
  let GR: Float32Array | null = null;
  let GG: Float32Array | null = null;
  let GB: Float32Array | null = null;
  if (glow > 0) {
    const rr = Math.max(1, Math.round(cs * 1.6));
    GR = blur(R, W, H, rr);
    GG = blur(G, W, H, rr);
    GB = blur(B, W, H, rr);
  }
  const gl = glow * 0.9;
  const out = new Uint8ClampedArray(n * 4);
  let o = 0;
  for (let y = 0; y < H; y++) {
    const dy = y / H - 0.5;
    for (let x = 0; x < W; x++, o += 4) {
      const i = y * W + x;
      const dx = x / W - 0.5;
      const vig = (1 - (dx * dx + dy * dy) * 1.1) * 255;
      let r = R[i]!;
      let g = G[i]!;
      let b = B[i]!;
      if (GR) {
        r += GR[i]! * gl;
        g += GG![i]! * gl;
        b += GB![i]! * gl;
      }
      out[o] = r * vig;
      out[o + 1] = g * vig;
      out[o + 2] = b * vig;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** True when the effect's ink falls on the bright parts of the source (so black is paper). */
function inksBright(id: EffectId, p: Reader): boolean {
  if (id === 'crt') return true;
  if (id === 'ascii') return luma(p.paper()) < 128;
  if (id === 'bitmap') return p.flag('invert');
  return false;
}

/**
 * Draws `spec` over `src` at the source's own size. Pure and deterministic: the same pixels and
 * spec give the same bytes. Every output pixel is opaque.
 */
export function renderEffect(src: Rgba, spec: EffectSpec): Rgba {
  const W = src.width;
  const H = src.height;
  if (W < 1 || H < 1) return { width: W, height: H, data: new Uint8ClampedArray(0) };
  const def = effectDef(spec.effect);
  const p = new Reader(def, effectParams(spec), presetOf(def, spec.preset));
  const long = Math.max(W, H);
  const k = long / REF_SIDE;
  const inv = REF_SIDE / long;
  const bright = inksBright(spec.effect, p);
  const ctx: Ctx = {
    d: flatten(src, bright ? 0 : 255),
    W,
    H,
    k,
    NX: noiseCoords(W, inv),
    NY: noiseCoords(H, inv),
    p,
  };
  let data: Uint8ClampedArray;
  switch (spec.effect) {
    case 'halftone':
      data = halftone(ctx, false);
      break;
    case 'noisy_halftone':
      data = halftone(ctx, true);
      break;
    case 'riso':
      data = inkLayers(ctx, false);
      break;
    case 'overprint':
      data = inkLayers(ctx, true);
      break;
    case 'dither':
      data = dither(ctx, false);
      break;
    case 'bitmap':
      data = dither(ctx, true);
      break;
    case 'ink_bleed':
      data = bleed(ctx);
      break;
    case 'ascii':
      data = ascii(ctx, bright);
      break;
    case 'crt':
      data = crt(ctx);
      break;
  }
  return { width: W, height: H, data };
}

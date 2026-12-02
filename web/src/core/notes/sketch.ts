// A note's pencil sketch (WP-10.25, R-33, ADR-0017): strokes drawn with perfect-freehand on a canvas
// the width of the note's column and 320 px tall (160 to 640). The strokes are kept as JSON (asset
// role sketch_data) so the sketch can be edited again; a 2x PNG (role sketch) is what every other
// reader shows. Pen and marker draw in one of three inks; the eraser removes the strokes it
// touches. Undo and redo step through strokes and erasures. Pure: the canvas and the upload are the
// caller's.
import { getStroke } from 'perfect-freehand';

export const SKETCH_TOOLS = ['pen', 'marker', 'eraser'] as const;
export type SketchTool = (typeof SKETCH_TOOLS)[number];
export const SKETCH_INKS = ['ink', 'accent', 'red'] as const;
export type SketchInk = (typeof SKETCH_INKS)[number];

export const SKETCH_HEIGHT = { min: 160, max: 640, initial: 320 } as const;
/** The PNG is drawn at twice the sketch's size. */
export const SKETCH_SCALE = 2;
/** How close the eraser must pass to a stroke's line, in sketch pixels. */
export const ERASER_RADIUS = 10;

/** The inks on paper: the colors the PNG is drawn in (the live view takes the theme's). */
export const PAPER_INKS: Record<SketchInk, string> = {
  ink: '#3d3a31',
  accent: '#ec5b2a',
  red: '#d23b3b',
};

export type Point = [x: number, y: number, pressure: number];

export interface Stroke {
  tool: 'pen' | 'marker';
  ink: SketchInk;
  points: Point[];
}

export interface SketchData {
  v: 1;
  width: number;
  height: number;
  strokes: Stroke[];
}

export interface SketchState {
  data: SketchData;
  past: Stroke[][];
  future: Stroke[][];
}

const SIZE: Record<Stroke['tool'], number> = { pen: 3.2, marker: 14 };
/** A marker is a translucent wash under the pen's line. */
export const MARKER_OPACITY = 0.38;

export function newSketch(width: number, height: number = SKETCH_HEIGHT.initial): SketchState {
  return {
    data: { v: 1, width: Math.round(width), height: clampHeight(height), strokes: [] },
    past: [],
    future: [],
  };
}

export function fromData(data: SketchData): SketchState {
  return { data, past: [], future: [] };
}

export const clampHeight = (h: number) =>
  Math.round(Math.min(SKETCH_HEIGHT.max, Math.max(SKETCH_HEIGHT.min, h)));

function step(state: SketchState, strokes: Stroke[]): SketchState {
  return {
    data: { ...state.data, strokes },
    past: [...state.past, state.data.strokes],
    future: [],
  };
}

/** A finished stroke; a stroke of no points draws nothing and is no step. */
export function addStroke(state: SketchState, stroke: Stroke): SketchState {
  if (!stroke.points.length) return state;
  const points = stroke.points.map(
    ([x, y, p]) => [round(x), round(y), Math.round(p * 100) / 100] as Point,
  );
  return step(state, [...state.data.strokes, { ...stroke, points }]);
}

const round = (n: number) => Math.round(n * 10) / 10;

function distanceToSegment(p: [number, number], a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function touches(stroke: Stroke, path: [number, number][], radius: number): boolean {
  const reach = radius + SIZE[stroke.tool] / 2;
  const pts = stroke.points;
  return path.some((p) =>
    pts.length === 1
      ? Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= reach
      : pts.some((a, i) => i > 0 && distanceToSegment(p, pts[i - 1], a) <= reach),
  );
}

/** One pass of the eraser: every stroke it touched goes, as one step. */
export function erase(
  state: SketchState,
  path: [number, number][],
  radius = ERASER_RADIUS,
): SketchState {
  const kept = state.data.strokes.filter((s) => !touches(s, path, radius));
  return kept.length === state.data.strokes.length ? state : step(state, kept);
}

export function undo(state: SketchState): SketchState {
  const prev = state.past.at(-1);
  if (!prev) return state;
  return {
    data: { ...state.data, strokes: prev },
    past: state.past.slice(0, -1),
    future: [state.data.strokes, ...state.future],
  };
}

export function redo(state: SketchState): SketchState {
  const next = state.future[0];
  if (!next) return state;
  return {
    data: { ...state.data, strokes: next },
    past: [...state.past, state.data.strokes],
    future: state.future.slice(1),
  };
}

/** A new height (not an undo step: strokes below the edge stay, as on paper). */
export function resize(state: SketchState, height: number): SketchState {
  return { ...state, data: { ...state.data, height: clampHeight(height) } };
}

export const canUndo = (s: SketchState) => s.past.length > 0;
export const canRedo = (s: SketchState) => s.future.length > 0;

/** The strokes as stored (sketch_data). */
export function sketchJson(data: SketchData): string {
  return JSON.stringify(data);
}

const isInk = (v: unknown): v is SketchInk => (SKETCH_INKS as readonly unknown[]).includes(v);
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

/** Stored strokes, or null when they are not a sketch. Bad strokes are left out. */
export function parseSketch(text: string): SketchData | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const o = raw as Partial<SketchData> | null;
  if (!o || o.v !== 1 || !num(o.width) || !num(o.height) || !Array.isArray(o.strokes)) return null;
  const strokes: Stroke[] = [];
  for (const s of o.strokes as Partial<Stroke>[]) {
    if (!s || (s.tool !== 'pen' && s.tool !== 'marker') || !isInk(s.ink)) continue;
    if (!Array.isArray(s.points)) continue;
    const points = s.points.filter(
      (p): p is Point => Array.isArray(p) && p.length === 3 && p.every(num),
    );
    if (points.length) strokes.push({ tool: s.tool, ink: s.ink, points });
  }
  return { v: 1, width: o.width!, height: clampHeight(o.height!), strokes };
}

/** A stroke's outline as an SVG path (the same shape on screen, in the PNG and in tests). */
export function strokePath(stroke: Stroke, done = true): string {
  const outline = getStroke(stroke.points, {
    size: SIZE[stroke.tool],
    thinning: stroke.tool === 'pen' ? 0.55 : 0.1,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: stroke.points.every((p) => p[2] === 0.5),
    last: done,
    start: { cap: true, taper: stroke.tool === 'pen' ? 4 : 0 },
    end: { cap: true, taper: stroke.tool === 'pen' ? 6 : 0 },
  });
  if (!outline.length) return '';
  const d = outline.reduce(
    (acc, [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ['M', ...outline[0], 'Q'] as (string | number)[],
  );
  d.push('Z');
  return d.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)).join(' ');
}

/** The sketch drawn on a 2D context at `scale` (the PNG), in paper inks on a clear ground. */
export function drawSketch(
  ctx: Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'scale' | 'fill' | 'globalAlpha'> & {
    fillStyle: string | CanvasGradient | CanvasPattern;
  },
  data: SketchData,
  scale = SKETCH_SCALE,
  makePath: (d: string) => Path2D = (d) => new Path2D(d),
): void {
  ctx.save();
  ctx.scale(scale, scale);
  for (const stroke of data.strokes) {
    const d = strokePath(stroke);
    if (!d) continue;
    ctx.globalAlpha = stroke.tool === 'marker' ? MARKER_OPACITY : 1;
    ctx.fillStyle = PAPER_INKS[stroke.ink];
    ctx.fill(makePath(d));
  }
  ctx.restore();
}

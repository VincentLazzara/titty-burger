// Region math for the in-page snip. captureVisibleTab takes a rect in page CSS px (viewport
// position + scroll, S2 D7). Regions beyond the viewport are out of v1.

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A drag smaller than this (CSS px, either side) is a click: the crosshair stays. */
export const MIN_SIDE = 4;

/** Press to release, clamped to the viewport, in whole CSS px (Firefox rounds a fraction out). */
export function selection(a: Point, b: Point, view: { width: number; height: number }): Rect {
  const clampX = (v: number) => Math.min(Math.max(Math.round(v), 0), Math.floor(view.width));
  const clampY = (v: number) => Math.min(Math.max(Math.round(v), 0), Math.floor(view.height));
  const left = clampX(Math.min(a.x, b.x));
  const right = clampX(Math.max(a.x, b.x));
  const top = clampY(Math.min(a.y, b.y));
  const bottom = clampY(Math.max(a.y, b.y));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function isClick(rect: Rect): boolean {
  return rect.width < MIN_SIDE || rect.height < MIN_SIDE;
}

export function toPage(rect: Rect, scroll: Point): Rect {
  return {
    x: rect.x + Math.round(scroll.x),
    y: rect.y + Math.round(scroll.y),
    width: rect.width,
    height: rect.height,
  };
}

/** Firefox draws at `scale × zoom` (TabBase.capture); devicePixelRatio already has the zoom. */
export function captureScale(devicePixelRatio: number, zoom: number): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return devicePixelRatio / z;
}

export function pixelSize(rect: Rect, devicePixelRatio: number): { width: number; height: number } {
  return {
    width: Math.round(rect.width * devicePixelRatio),
    height: Math.round(rect.height * devicePixelRatio),
  };
}

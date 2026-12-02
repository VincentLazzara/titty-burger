// An uploaded collection icon (the icon picker's Upload tab): an SVG is sanitized (DOMPurify's SVG
// profile, no scripts, no foreignObject, no style sheets, no reference outside the file) and stored
// as a base64 data: URI of at most MAX_ICON_SRC characters; a one-colour SVG is marked `mono`, so
// it is drawn as a mask in the icon's colour. A PNG, JPEG or WebP is drawn on a canvas at 96 px
// (or smaller, until it fits) and stored as a PNG data: URI. The stored value is only ever shown
// through <img src> or a CSS mask, never as markup.
import DOMPurify from 'dompurify';
import { MAX_ICON_SRC } from '@/core/page/identity_props';

/** Larger files are refused before they are read: an icon is small. */
export const MAX_SVG_FILE = 200 * 1024;
export const MAX_RASTER_FILE = 8 * 1024 * 1024;
export const RASTER_SIZES = [96, 72, 56, 40] as const;

export type UploadError = 'too_big' | 'unreadable';

export class IconUploadError extends Error {
  constructor(readonly code: UploadError) {
    super(code);
  }
}

const RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export const isSvgFile = (f: { type: string; name: string }) =>
  f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);
export const isRasterFile = (f: { type: string }) => RASTER_TYPES.has(f.type);

/** `#id` only: anything else (a URL, a data: URI) reaches outside the file. */
const LOCAL_REF = /^\s*#/;
const URL_FN = /url\(\s*(['"]?)\s*([^'")]*)\1\s*\)/gi;
const outsideUrl = (value: string) =>
  [...value.matchAll(URL_FN)].some((m) => !LOCAL_REF.test(m[2])) || /@import/i.test(value);

let purifier: ReturnType<typeof DOMPurify> | null = null;

function svgPurifier() {
  if (purifier) return purifier;
  // An instance of its own, so the hook never reaches the reader's sanitizer.
  const p = DOMPurify();
  p.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    if ((name === 'href' || name === 'xlink:href') && !LOCAL_REF.test(data.attrValue)) {
      data.keepAttr = false;
    } else if (name.startsWith('on') || outsideUrl(data.attrValue)) {
      data.keepAttr = false;
    }
  });
  purifier = p;
  return p;
}

/** The SVG with everything that could run or fetch taken out; null if it is not an SVG. */
export function sanitizeSvg(text: string): string | null {
  const clean = svgPurifier().sanitize(text, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'style', 'image', 'iframe', 'a'],
    ALLOW_DATA_ATTR: false,
  });
  const doc = new DOMParser().parseFromString(clean, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror'))
    return null;
  // Without a namespace the browser does not draw it as an image.
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return new XMLSerializer().serializeToString(root);
}

/** An inline style's declarations, by lower-case property. */
function styleDecls(style: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const decl of style.split(';')) {
    const at = decl.indexOf(':');
    if (at > 0) out.set(decl.slice(0, at).trim().toLowerCase(), decl.slice(at + 1).trim());
  }
  return out;
}
const NO_PAINT = new Set(['none', 'transparent']);
const SHAPES = /^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan|textpath)$/;
/** Painted only as a shape's outline or coverage, never in a colour of their own. */
const UNPAINTED = /^(clippath|mask)$/;

/** A colour as one spelling: `#000`, `#000000` and `black` are the same black. */
function sameSpelling(v: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (v === 'black') return '#000000';
  if (v === 'white') return '#ffffff';
  return v;
}

interface Paint {
  fill: string;
  stroke: string;
  color: string;
}

/**
 * Whether a sanitized SVG uses at most one colour: the colours its shapes are painted in, with
 * fill, stroke and color inherited as SVG does (an unset fill is black; currentColor is the
 * inherited color, black in an <img>), `none` aside. A gradient or pattern (`url(#…)`) is more
 * than one colour.
 */
export function isOneColour(svg: string): boolean {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const colours = new Set<string>();
  let drawn = false;
  let multi = false;
  const own = (el: Element, inline: Map<string, string>, prop: string): string | undefined => {
    const v = (inline.get(prop) ?? el.getAttribute(prop))?.trim().toLowerCase();
    return v === undefined || v === '' || v === 'inherit' ? undefined : v;
  };
  const visit = (el: Element, up: Paint) => {
    if (multi) return;
    const tag = el.nodeName.toLowerCase();
    if (/^(linear|radial)gradient$|^pattern$/.test(tag)) {
      multi = true;
      return;
    }
    if (UNPAINTED.test(tag)) return;
    const inline = styleDecls(el.getAttribute('style') ?? '');
    const color = own(el, inline, 'color') ?? up.color;
    const paint: Paint = {
      fill: own(el, inline, 'fill') ?? up.fill,
      stroke: own(el, inline, 'stroke') ?? up.stroke,
      color,
    };
    const stop = own(el, inline, 'stop-color');
    const used = SHAPES.test(tag) ? [paint.fill, paint.stroke] : [];
    if (stop) used.push(stop);
    if (SHAPES.test(tag)) drawn = true;
    for (const raw of used) {
      const v = raw === 'currentcolor' ? color : raw;
      if (NO_PAINT.has(v)) continue;
      if (v.startsWith('url(')) {
        multi = true;
        return;
      }
      colours.add(sameSpelling(v));
    }
    for (const child of el.children) visit(child, paint);
  };
  visit(doc.documentElement, { fill: '#000000', stroke: 'none', color: '#000000' });
  return !multi && drawn && colours.size <= 1;
}

/** UTF-8 bytes as base64. */
export function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export interface PreparedIcon {
  src: string;
  mono: boolean;
}

/** An SVG's text as an icon: sanitized, a data: URI within the limit, and whether it is mono. */
export function svgIcon(text: string): PreparedIcon {
  const clean = sanitizeSvg(text);
  if (!clean) throw new IconUploadError('unreadable');
  const src = `data:image/svg+xml;base64,${base64(clean)}`;
  if (src.length > MAX_ICON_SRC) throw new IconUploadError('too_big');
  return { src, mono: isOneColour(clean) };
}

async function decode(file: Blob): Promise<CanvasImageSource & { width: number; height: number }> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(file);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A picture drawn to fit a square of `size` px (transparent around it), as a PNG data: URI. */
function drawPng(img: CanvasImageSource & { width: number; height: number }, size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new IconUploadError('unreadable');
  const scale = Math.min(size / img.width, size / img.height);
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
  return canvas.toDataURL('image/png');
}

/** A PNG, JPEG or WebP as an icon: 96 px, or smaller until it fits the limit. */
export async function rasterIcon(file: Blob): Promise<PreparedIcon> {
  let img;
  try {
    img = await decode(file);
  } catch {
    throw new IconUploadError('unreadable');
  }
  if (!img.width || !img.height) throw new IconUploadError('unreadable');
  for (const size of RASTER_SIZES) {
    const src = drawPng(img, size);
    if (!src.startsWith('data:image/png;base64,')) throw new IconUploadError('unreadable');
    if (src.length <= MAX_ICON_SRC) return { src, mono: false };
  }
  throw new IconUploadError('too_big');
}

/** A file from the picker, a drop or a paste, as an icon. */
export async function fileIcon(file: File): Promise<PreparedIcon> {
  if (isSvgFile(file)) {
    if (file.size > MAX_SVG_FILE) throw new IconUploadError('too_big');
    return svgIcon(await file.text());
  }
  if (isRasterFile(file)) {
    if (file.size > MAX_RASTER_FILE) throw new IconUploadError('too_big');
    return rasterIcon(file);
  }
  throw new IconUploadError('unreadable');
}

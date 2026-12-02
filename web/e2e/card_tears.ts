// What e2e:web_card_tears measures on a card, shot by shot (round 3, v1-cards; the user,
// 2026-12-01: "There are a lot of little visual tears over the cards image when interacted with").
// Ported from the tears investigation's scripts (r3-tears-c/scripts: seams, tears, layercount,
// probe). Test code only.
//
// - leak: no pixel within 3 device px outside the frame's rounded shape differs from a shot with
//   the frame's children hidden (content painting past the clip);
// - gap: with the frame's ground magenta, no magenta pixel inside the shape (the frame's ground
//   showing round a face that should cover it: a hairline mid-lift, an empty plate mid-flip);
// - geometry: the hover bar's box meets no words, the select circle, the saved date or a picture's
//   edge, ±4 px; the select circle and the saved date sit inside a picture or clear of it;
// - layers (Chrome): CDP's LayerTree shows no drawing layer inside a resting card and at most 2
//   inside a hovered one.
//
// Transitions are paused and sought with the Web Animations API, never slowed: slowing them 25×
// blanked the pictures in the investigation's own harness. Headless screenshots repaint the whole
// frame, so they cannot show the Mac compositor's own seams (the exact line in the user's crop);
// the layer budget stands in for that, and a look on the user's Mac is the last check.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { CDPSession, Page } from 'puppeteer-core';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Chrome's binary: $CHROME_PATH or $CHROME_BIN, then the macOS default, then one on PATH. */
export function chromePath(): string {
  const set = process.env.CHROME_PATH ?? process.env.CHROME_BIN;
  if (set) return set;
  if (process.platform === 'darwin' && existsSync(MAC_CHROME)) return MAC_CHROME;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'])
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim();
    } catch {
      // the next name
    }
  throw new Error('Chrome not found: install Chrome, or set CHROME_PATH.');
}

/** A card on screen: its host's selector, its face (with its site look), what it can do. */
export interface CardPick {
  key: string;
  sel: string;
  /** The frame is the card's ground by design (a catalog plate inset in it, a sticky note). */
  frameIsGround: boolean;
  flips: boolean;
  stack: boolean;
}

/** The frame of a card host: its `.card-frame`, a pinned tile's clip, or the host itself. */
export const FRAME = '.card-frame, [data-pin-frame]';

/** One card per face on the page (site cards by look), in the main pane. */
export function pickCards(page: Page, want: readonly string[]): Promise<CardPick[]> {
  return page.evaluate((keys) => {
    const out: CardPick[] = [];
    const seen = new Set<string>();
    for (const host of document.querySelectorAll<HTMLElement>(
      '#library-main [data-item].card-host',
    )) {
      const look = host.querySelector('[data-look]')?.getAttribute('data-look');
      const face = host.getAttribute('data-face') ?? '?';
      const key = look && face === 'site' ? `site:${look}` : face;
      if (seen.has(key) || (keys.length && !keys.includes(key))) continue;
      const r = host.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) continue;
      seen.add(key);
      const frame = host.querySelector('.card-frame');
      out.push({
        key,
        sel: `[data-item="${host.getAttribute('data-item')}"].card-host`,
        frameIsGround: !!frame?.matches('.catalog-frame, .face-bare'),
        flips: !!host.querySelector('[data-action="info"]'),
        stack: !!host.closest('.stack-card'),
      });
    }
    return out;
  }, want);
}

/** A decoded screenshot: RGBA bytes. */
export interface Pixels {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

export async function decode(png: Uint8Array): Promise<Pixels> {
  const img = await loadImage(Buffer.from(png));
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, data: ctx.getImageData(0, 0, img.width, img.height).data };
}

function diff(a: Pixels, b: Pixels, x: number, y: number): number {
  const i = (y * a.w + x) * 4;
  return Math.max(
    Math.abs(a.data[i] - b.data[i]),
    Math.abs(a.data[i + 1] - b.data[i + 1]),
    Math.abs(a.data[i + 2] - b.data[i + 2]),
  );
}

/** Signed distance from a point to a rounded rect, device px (negative inside). */
function sdRoundRect(
  px: number,
  py: number,
  r: { x: number; y: number; w: number; h: number; r: number },
) {
  const qx = Math.abs(px - (r.x + r.w / 2)) - (r.w / 2 - r.r);
  const qy = Math.abs(py - (r.y + r.h / 2)) - (r.h / 2 - r.r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r.r;
}

/**
 * Pauses every running transition and animation with an end (a hover's lift, the bar's fade, a
 * flip); returns the longest one's end, ms. `seek` then puts them all at one time.
 */
export const pause = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __tears?: Animation[] };
    w.__tears = [];
    let end = 0;
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running') continue;
      const t = a.effect?.getComputedTiming().endTime;
      if (typeof t !== 'number' || !Number.isFinite(t)) continue;
      a.pause();
      end = Math.max(end, t);
      w.__tears.push(a);
    }
    return end;
  });

export const seek = (page: Page, ms: number) =>
  page.evaluate((t) => {
    for (const a of (window as unknown as { __tears?: Animation[] }).__tears ?? [])
      a.currentTime = Math.min(t, Number(a.effect?.getComputedTiming().endTime ?? t));
  }, ms);

export const release = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __tears?: Animation[] };
    for (const a of w.__tears ?? []) a.finish();
    w.__tears = [];
  });

/** The frame's box after transforms (CSS px) and its corner radius as drawn. */
export function frameBox(page: Page, sel: string) {
  return page.evaluate(
    (s, frameOf) => {
      const host = document.querySelector<HTMLElement>(s);
      if (!host) return null;
      const frame =
        host.querySelector<HTMLElement>(frameOf) ??
        host.querySelector<HTMLElement>('.card-host') ??
        host;
      const r = frame.getBoundingClientRect();
      const cs = getComputedStyle(frame);
      const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
      return {
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        r: (parseFloat(cs.borderTopLeftRadius) || 0) * Math.abs(m.a),
      };
    },
    sel,
    FRAME,
  );
}

export interface PixelCheck {
  leak: number;
  gap: number;
  leakAt: Record<string, number>;
  gapAt: Record<string, number>;
  png: Uint8Array;
}

/**
 * Shoots the card three ways (as it is, its frame's children hidden, its frame's ground magenta)
 * and counts leak and gap pixels; then as it is again, and a pixel that changed between the two
 * plain shots (the saved date typing in, a picture's frame) counts for neither. `ground`: whether
 * to count gap pixels (not on a frame that is the card's ground by design).
 */
export async function pixels(page: Page, sel: string, ground: boolean): Promise<PixelCheck> {
  const g = await frameBox(page, sel);
  if (!g) throw new Error(`no card ${sel}`);
  const clip = {
    x: Math.max(0, Math.floor(g.x - 8)),
    y: Math.max(0, Math.floor(g.y - 8)),
    width: Math.ceil(g.w + 16),
    height: Math.ceil(g.h + 16),
  };
  const shoot = async () =>
    (await page.screenshot({ clip, type: 'png', captureBeyondViewport: false })) as Uint8Array;
  const normal = await shoot();
  const ref = (css: string) =>
    page.evaluate(
      (s, text, frameOf) => {
        const host = document.querySelector(s)!;
        const frame =
          host.querySelector<HTMLElement>(frameOf) ??
          host.querySelector<HTMLElement>('.card-host') ??
          host;
        frame.setAttribute('data-tears-frame', '');
        let style = document.getElementById('__tears') as HTMLStyleElement | null;
        if (!style) {
          style = document.createElement('style');
          style.id = '__tears';
          document.head.append(style);
        }
        style.textContent = text;
      },
      sel,
      css,
      FRAME,
    );
  await ref(
    '[data-tears-frame] > *, [data-tears-frame]::before, [data-tears-frame]::after { visibility: hidden !important; }',
  );
  const hidden = await shoot();
  await ref('[data-tears-frame] { background: #ff00ff !important; }');
  const magenta = await shoot();
  await page.evaluate(() => {
    document.getElementById('__tears')?.remove();
    document.querySelector('[data-tears-frame]')?.removeAttribute('data-tears-frame');
  });
  const again = await shoot();
  const [a, b, c, a2] = await Promise.all([
    decode(normal),
    decode(hidden),
    decode(magenta),
    decode(again),
  ]);
  const s = a.w / clip.width;
  const rect = { x: (g.x - clip.x) * s, y: (g.y - clip.y) * s, w: g.w * s, h: g.h * s, r: g.r * s };
  const side = (x: number, y: number) => {
    const v = y < rect.y + rect.h / 3 ? 't' : y > rect.y + (2 * rect.h) / 3 ? 'b' : 'm';
    const h = x < rect.x + rect.w / 3 ? 'l' : x > rect.x + (2 * rect.w) / 3 ? 'r' : 'c';
    return v + h;
  };
  const out: PixelCheck = { leak: 0, gap: 0, leakAt: {}, gapAt: {}, png: normal };
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++) {
      const d = sdRoundRect(x + 0.5, y + 0.5, rect);
      if (diff(a, a2, x, y) > 8) continue;
      if (d > 1.2 && d < 3 * s) {
        if (diff(a, b, x, y) > 24) {
          out.leak++;
          out.leakAt[side(x, y)] = (out.leakAt[side(x, y)] ?? 0) + 1;
        }
      } else if (ground && d < -0.8) {
        if (diff(a, c, x, y) > 40) {
          out.gap++;
          out.gapAt[side(x, y)] = (out.gapAt[side(x, y)] ?? 0) + 1;
        }
      }
    }
  return out;
}

/**
 * The hover bar's box against what it must not meet, in the page (CSS px): words, the select
 * circle, the saved date, a picture's edge; and the select circle and the saved date against a
 * picture's edge. ±4 px. Returns one line per problem.
 */
export function geometry(page: Page, sel: string): Promise<string[]> {
  return page.evaluate(
    (s, frameOf) => {
      const host = document.querySelector<HTMLElement>(s);
      if (!host) return [`no card ${s}`];
      const frame =
        host.querySelector<HTMLElement>(frameOf) ??
        host.querySelector<HTMLElement>('.card-host') ??
        host;
      type B = { x: number; y: number; r: number; b: number };
      const box = (e: Element): B => {
        const r = e.getBoundingClientRect();
        return { x: r.left, y: r.top, r: r.right, b: r.bottom };
      };
      const grow = (q: B, n: number): B => ({ x: q.x - n, y: q.y - n, r: q.r + n, b: q.b + n });
      const meets = (p: B, q: B) =>
        Math.min(p.r, q.r) - Math.max(p.x, q.x) > 0 && Math.min(p.b, q.b) - Math.max(p.y, q.y) > 0;
      const shown = (e: Element) => {
        let op = 1;
        for (let a: Element | null = e; a && a !== document.body; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.visibility === 'hidden' || cs.display === 'none') return false;
          op *= Number(cs.opacity);
        }
        const r = e.getBoundingClientRect();
        return op > 0.1 && r.width > 0 && r.height > 0;
      };
      /** A box clipped by its overflow-clipping ancestors up to the frame. */
      const clipped = (e: Element): B | null => {
        let q = box(e);
        for (let a = e.parentElement; a && a !== frame.parentElement; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.overflow === 'visible' && cs.overflowX === 'visible') continue;
          const c = box(a);
          q = {
            x: Math.max(q.x, c.x),
            y: Math.max(q.y, c.y),
            r: Math.min(q.r, c.r),
            b: Math.min(q.b, c.b),
          };
        }
        return q.r - q.x > 0 && q.b - q.y > 0 ? q : null;
      };
      const fr = box(frame);
      const issues: string[] = [];
      const name = (e: Element) =>
        `${e.tagName.toLowerCase()}${[...e.attributes]
          .filter((a) => a.name.startsWith('data-'))
          .map((a) => `[${a.name}]`)
          .join('')}`;
      // The pictures: their edges a control must keep clear of, less those on the frame's own edge.
      const pictures = [
        ...frame.querySelectorAll(
          'img, [data-panel], [data-picture], .catalog-plate, .tile-picture, .face-book-stage, .card-img',
        ),
      ]
        .filter((e) => !e.closest('[data-card-bar], [data-corner-row], .card-select') && shown(e))
        .map((e) => ({ e, q: clipped(e) }))
        .filter(
          (p): p is { e: Element; q: B } => !!p.q && p.q.r - p.q.x > 30 && p.q.b - p.q.y > 30,
        );
      const edgeClear = (what: string, c: B) => {
        for (const { e, q } of pictures) {
          const on = {
            x: Math.abs(q.x - fr.x) < 1.5,
            y: Math.abs(q.y - fr.y) < 1.5,
            r: Math.abs(q.r - fr.r) < 1.5,
            b: Math.abs(q.b - fr.b) < 1.5,
          };
          const inner = {
            x: on.x ? -1e9 : q.x + 4,
            y: on.y ? -1e9 : q.y + 4,
            r: on.r ? 1e9 : q.r - 4,
            b: on.b ? 1e9 : q.b - 4,
          };
          const outer = {
            x: on.x ? -1e9 : q.x - 4,
            y: on.y ? -1e9 : q.y - 4,
            r: on.r ? 1e9 : q.r + 4,
            b: on.b ? 1e9 : q.b + 4,
          };
          const inside = c.x >= inner.x && c.y >= inner.y && c.r <= inner.r && c.b <= inner.b;
          if (!inside && meets(c, outer))
            issues.push(
              `${what} on the edge of ${name(e)} (${what} ${[c.x - fr.x, c.y - fr.y, c.r - fr.x, c.b - fr.y].map((v) => v.toFixed(1)).join(',')}; picture ${[q.x - fr.x, q.y - fr.y, q.r - fr.x, q.b - fr.y].map((v) => v.toFixed(1)).join(',')})`,
            );
        }
      };
      const bar = host.querySelector('[data-card-bar]');
      const select = host.querySelector('[data-select-circle]');
      const saved = host.querySelector('.saved-date');
      if (bar && shown(bar)) {
        const b = box(bar);
        if (b.x < fr.x - 0.5 || b.r > fr.r + 0.5 || b.y < fr.y - 0.5 || b.b > fr.b + 0.5)
          issues.push('bar leaves the frame');
        const near = grow(b, 4);
        for (const [what, e] of [
          ['select circle', select],
          ['saved date', saved],
        ] as const)
          if (e && shown(e) && meets(near, box(e))) issues.push(`bar meets the ${what}`);
        const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        const hit = new Set<string>();
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          const el = t.parentElement;
          if (!t.textContent?.trim() || !el || bar.contains(el) || !shown(el)) continue;
          if (el.closest('[role="tooltip"], [aria-hidden="true"]')) continue;
          const range = document.createRange();
          range.selectNodeContents(t);
          for (const r of range.getClientRects())
            if (meets(near, { x: r.left, y: r.top, r: r.right, b: r.bottom }))
              hit.add(t.textContent.trim().slice(0, 24));
        }
        if (hit.size) issues.push(`bar meets words: ${[...hit].join(' | ')}`);
        edgeClear('bar', b);
        // A stack's count steps aside while the bar shows.
        const count = host.closest('.stack-card')?.querySelector('.stack-count');
        if (count && shown(count) && meets(near, box(count)))
          issues.push('bar meets the stack count');
      }
      if (select && shown(select)) edgeClear('select circle', box(select));
      if (saved && shown(saved)) edgeClear('saved date', box(saved));
      return issues;
    },
    sel,
    FRAME,
  );
}

type Layer = { layerId: string; backendNodeId?: number; drawsContent: boolean };

/** Keeps CDP's layer tree as Chrome last reported it (LayerTree on for the whole session). */
export async function watchLayers(cdp: CDPSession): Promise<{ latest: () => Layer[] }> {
  let latest: Layer[] = [];
  cdp.on('LayerTree.layerTreeDidChange', (e: { layers?: Layer[] }) => {
    if (e.layers) latest = e.layers;
  });
  await cdp.send('LayerTree.enable');
  return { latest: () => latest };
}

/** Drawing layers inside the card (its descendants, not the host), by compositing reason. */
export async function layers(
  cdp: CDPSession,
  page: Page,
  sel: string,
  tree: { latest: () => Layer[] },
): Promise<string[]> {
  // Two frames and a moment, so the tree Chrome reports is the one drawn now.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  await new Promise((r) => setTimeout(r, 250));
  // The card's own nodes, in one call: its subtree's backend ids, less the host's.
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
  if (!nodeId) return [];
  const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: -1, pierce: true });
  type Node = { backendNodeId: number; children?: Node[]; pseudoElements?: Node[] };
  const inside = new Set<number>();
  const walk = (n: Node) => {
    for (const c of [...(n.children ?? []), ...(n.pseudoElements ?? [])]) {
      inside.add(c.backendNodeId);
      walk(c);
    }
  };
  walk(node as Node);
  const out: string[] = [];
  for (const l of tree.latest()) {
    if (!l.drawsContent || !l.backendNodeId || !inside.has(l.backendNodeId)) continue;
    const why = await cdp
      .send('LayerTree.compositingReasons', { layerId: l.layerId })
      .catch(() => ({ compositingReasons: [] as string[] }));
    out.push((why.compositingReasons[0] ?? '?').replace(/\.$/, ''));
  }
  return out;
}

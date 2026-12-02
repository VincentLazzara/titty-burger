// vitest:pixel_grid (round 3, v2-grid): the containers cards sit in start on whole pixels. The
// tears investigation (2026-12-01) found every card a fraction of a pixel off the grid: the main
// pane's `padding-inline: clamp(16px, 3.2vw, 56px)` is 46.08 px at 1440 px, so every card sat at
// x + 0.078, and every edge and rounded clip of it was antialiased (the user: "a lot of little
// visual tears over the cards image"). This lint keeps the recipe out:
//
// - spacing (padding, margin, gap, inset and the offsets) never uses a viewport or container unit
//   (vw, vh, dvh, cqi, cqw ...) unless it is wrapped in round();
// - a box centred with auto margins under a max-width lands on half a pixel at every other width:
//   it centres with round() instead;
// - the main pane rounds its padding and its centring, and a page sheet on a phone cancels exactly
//   the padding the pane has (an unrounded copy would leave it 0.2 px off and 0.4 px too wide);
// - the grids draw their boxes with snapBox (lib/snap.ts), so the text above them can't put the
//   cards between pixels (e2e:web_pixel_grid measures it in Firefox and Chrome).
//
// Each exception says why its box holds no card. A stale exception fails, so the list only shrinks.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(`${SRC}${path}`, 'utf8');

/** Every stylesheet of the web library, relative to src/. */
function stylesheets(dir = ''): string[] {
  return readdirSync(`${SRC}${dir}`, { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : stylesheets(`${path}/`);
    return e.name.endsWith('.css') ? [path] : [];
  });
}

interface Rule {
  file: string;
  /** The selector, after the at-rules around it (`@media (max-width: 767px) → .page-doc`). */
  selector: string;
  declarations: { property: string; value: string }[];
}

/** The style rules of a stylesheet, with the at-rules around each. */
function rules(file: string, css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  const stack: { prelude: string; body: string }[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') {
      const prelude = text.slice(start, i).trim().split(';').pop()!.trim();
      stack.push({ prelude, body: '' });
      start = i + 1;
    } else if (c === '}') {
      const block = stack.pop();
      if (!block) continue;
      block.body += text.slice(start, i);
      start = i + 1;
      if (block.prelude.startsWith('@')) continue;
      const around = stack.map((s) => s.prelude).filter((p) => p.startsWith('@'));
      out.push({
        file,
        selector: [...around, block.prelude.replace(/\s+/g, ' ')].join(' → '),
        declarations: block.body
          .split(';')
          .map((d) => d.trim())
          .filter((d) => d.includes(':'))
          .map((d) => {
            const at = d.indexOf(':');
            return { property: d.slice(0, at).trim(), value: d.slice(at + 1).trim() };
          }),
      });
    }
  }
  return out;
}

/** `value` without its round(...) calls (balanced parentheses). */
function withoutRound(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    if (value.startsWith('round(', i)) {
      let depth = 0;
      let j = i + 'round'.length;
      for (; j < value.length; j++) {
        if (value[j] === '(') depth++;
        else if (value[j] === ')' && --depth === 0) break;
      }
      i = j;
      continue;
    }
    out += value[i];
  }
  return out;
}

const SPACING =
  /^(padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left)(-(inline|block|top|right|bottom|left)(-(start|end))?)?$/;
const FLUID_UNIT =
  /\d(vw|vh|vi|vb|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|cqw|cqh|cqi|cqb|cqmin|cqmax)\b/;

/** Spacing in viewport or container units that is no card's edge. */
const FLUID_EXCEPTIONS: Record<string, string> = {
  'styles.css .page-dock-stick top':
    "the page dock's sticky offset: controls, not a card (a1-page retires the dock)",
  'styles.css .style-preview-doc gap':
    'a miniature of the page drawn at a quarter scale in the style gallery: resampled by design',
  'styles.css .style-preview-doc padding': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-cover margin': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-title gap': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-lines gap': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-tiles gap': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-sep-dots gap': 'the style gallery miniature (scaled by design)',
  'styles.css .style-preview-sep-ornament gap': 'the style gallery miniature (scaled by design)',
  'styles/gate.css .spitoon-scene left':
    "the sign-in gate's full-bleed picture: a background, no card in it",
  'styles/gate.css .spitoon-scene top': "the sign-in gate's full-bleed picture",
  'styles/tree.css :is(.page-children-bento, .page-collection-block) .home-card-mast top':
    "words inside a collection card: the card's own edge does not move",
  'styles/tree.css :is(.page-children-bento, .page-collection-block) .home-card-mast left':
    'words inside a collection card',
  'styles/tree.css :is(.page-children-bento, .page-collection-block) .home-card-mast right':
    'words inside a collection card',
  'styles/tree.css :is(.page-children-bento, .page-collection-block) .home-card.is-cover .home-card-count left':
    'the count inside a collection card',
  'styles/tree.css :is(.page-children-bento, .page-collection-block) .home-card.is-cover .home-card-count bottom':
    'the count inside a collection card',
};

/** Boxes centred with auto margins under a max-width that hold no card. */
const CENTRED_EXCEPTIONS: Record<string, string> = {
  'styles/notebook.css .nb-sheet': 'a notebook sheet of text: no card in it',
};

/** Margins and padding worked out as a half (`/ 2`, `50%`) that hold no card. */
const HALF_EXCEPTIONS: Record<string, string> = {
  "styles.css .page-root[data-dock='gutter'] .page-dock-stick margin-left":
    "the page dock's tray beside the page: controls, not a card (a1-page retires the dock)",
  'styles/title_style.css .page-title-icon margin-top':
    "the page title's icon button, centred on the title's first line: no card",
  'styles/title_style.css .ts-aa margin-top':
    'the title\'s "Aa" button, centred on its line: no card',
};

const all = stylesheets().flatMap((file) => rules(file, read(file)));
const key = (r: Rule) => `${r.file} ${r.selector.split(' → ').pop()}`;

describe('pixel grid', () => {
  it('reads the stylesheets', () => {
    expect(all.length).toBeGreaterThan(500);
    expect(all.some((r) => r.selector === '.main-pane')).toBe(true);
  });

  it('spacing never uses a viewport or container unit unless it is rounded', () => {
    const found = new Map<string, string>();
    for (const r of all)
      for (const d of r.declarations)
        if (SPACING.test(d.property) && FLUID_UNIT.test(withoutRound(d.value)))
          found.set(`${key(r)} ${d.property}`, d.value);
    const unexplained = [...found].filter(([k]) => !(k in FLUID_EXCEPTIONS));
    expect(
      unexplained.map(([k, v]) => `${k}: ${v}`),
      'round it: round(down, clamp(...), 1px), or say why the box holds no card',
    ).toEqual([]);
    const stale = Object.keys(FLUID_EXCEPTIONS).filter((k) => !found.has(k));
    expect(stale, 'exceptions that no longer apply: take them out').toEqual([]);
  });

  it('a margin or padding worked out as a half is rounded', () => {
    // The page beside the dock was centred with calc((100% - room - page) / 2): 1.5 px at 1513 px.
    const found = new Map<string, string>();
    for (const r of all)
      for (const d of r.declarations) {
        if (!/^(margin|padding)(-[a-z-]+)?$/.test(d.property)) continue;
        const bare = withoutRound(d.value);
        if (/\/\s*2\b/.test(bare) || /\b50%/.test(bare))
          found.set(`${key(r)} ${d.property}`, d.value);
      }
    const unexplained = [...found].filter(([k]) => !(k in HALF_EXCEPTIONS));
    expect(
      unexplained.map(([k, v]) => `${k}: ${v}`),
      'round it: round(down, (...) / 2, 1px), or say why the box holds no card',
    ).toEqual([]);
    const stale = Object.keys(HALF_EXCEPTIONS).filter((k) => !found.has(k));
    expect(stale, 'exceptions that no longer apply: take them out').toEqual([]);
  });

  it('a box under a max-width is not centred with auto margins', () => {
    const found = new Set<string>();
    for (const r of all) {
      const max = r.declarations.some(
        (d) => d.property === 'max-width' && /^\d+(\.\d+)?px$/.test(d.value),
      );
      const auto = r.declarations.some(
        (d) =>
          (d.property === 'margin-inline' || d.property === 'margin') &&
          d.value.split(/\s+/).includes('auto'),
      );
      if (max && auto) found.add(key(r));
    }
    const unexplained = [...found].filter((k) => !(k in CENTRED_EXCEPTIONS));
    expect(
      unexplained,
      'keep the room even, max-width: calc(<max> - mod(100% - <max>, 2px)), or round the margins',
    ).toEqual([]);
    const stale = Object.keys(CENTRED_EXCEPTIONS).filter((k) => !found.has(k));
    expect(stale, 'exceptions that no longer apply: take them out').toEqual([]);
  });

  it('the main pane rounds its padding and its centring', () => {
    const pane = all.filter(
      (r) => r.file === 'styles/home.css' && /(^| )\.main-pane$/.test(r.selector),
    );
    const values = (property: string) =>
      pane.flatMap((r) =>
        r.declarations.filter((d) => d.property === property).map((d) => d.value),
      );
    // The pane's padding, on a phone and from 768 px.
    const pads = values('--pane-pad');
    expect(pads.length).toBe(2);
    for (const v of pads) expect(v).toMatch(/^round\(down, clamp\(.*\), 1px\)$/);
    expect(values('padding-inline')).toEqual(['var(--pane-pad)']);
    // LibraryScreen's `mx-auto max-w-[1720px]` centres it on half a pixel at odd widths.
    expect(read('ui/library/LibraryScreen.tsx')).toMatch(/main-pane[^"]*max-w-\[1720px\]/);
    expect(values('margin-inline')).toEqual(['max(0px, round(down, (100% - 1720px) / 2, 1px))']);
  });

  it('the page document keeps the room beside it even, so its auto margins are whole', () => {
    const value = (selector: string, property: string) =>
      all
        .filter((r) => r.file === 'styles.css' && r.selector === selector)
        .flatMap((r) => r.declarations.filter((d) => d.property === property))
        .map((d) => d.value);
    expect(value('.page-doc', 'max-width')).toEqual([
      'calc(var(--page-max) - mod(100% - var(--page-max), 2px))',
    ]);
    expect(value('.page-doc', '--page-max')).toEqual(['1100px']);
    expect(value('.page-doc', 'margin-inline')).toEqual(['auto']);
    // A wide page changes the width it aims at, not the formula.
    expect(value('.page-doc[data-wide]', '--page-max')).toEqual(['1500px']);
    expect(value('.page-doc[data-wide]', 'max-width')).toEqual([]);
  });

  it("a page sheet on a phone cancels exactly the pane's padding", () => {
    const sheet = all.find(
      (r) =>
        r.file === 'styles.css' &&
        r.selector === '@media (max-width: 767px) → .page-doc[data-sheet]',
    );
    expect(sheet).toBeDefined();
    const margin = sheet!.declarations.find((d) => d.property === 'margin-inline')?.value;
    expect(margin).toBe('calc(-1 * var(--pane-pad, 16px))');
  });

  it('the grids draw their boxes on the device pixel grid', () => {
    for (const file of ['ui/library/Masonry.tsx', 'ui/page/items/ItemField.tsx']) {
      const code = read(file);
      expect(code, file).toMatch(/import \{[^}]*\bsnapBox\b[^}]*\} from '@\/lib\/snap'/);
      expect(code, file).toMatch(/useSnapOrigin\(/);
    }
  });
});

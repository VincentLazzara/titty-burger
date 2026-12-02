// vitest:card_surfaces (round 3, v1-cards): the recipe behind the cards' "little visual tears"
// (the user, 2026-12-01) stays out of every card. WP-10.58 traced "dark hairlines under the hover
// bar" to GPU layers split under a translucent, backdrop-blurred bar over a zoomed picture in a
// rounded clip, fixed two looks and left the rest; nothing held the fix. This lint holds it:
//
// - no backdrop-blur or backdrop-filter on anything inside a card frame: the bar, the corner
//   controls, the tags, pills and play buttons over pictures, the glass caption, the stack count;
// - no hover zoom (a transform scale) on a card's picture (`.card-img`, `.tile-lift`);
// - `.img-fade` fades in and lets go (fill-mode backwards): `both` kept every picture on a GPU
//   layer of its own for good.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(`${SRC}${path}`, 'utf8');

/** The components that draw inside a card frame (or on a card, over its picture). */
const CARD_TSX = [
  'ui/library/Card.tsx',
  'ui/library/CardHoverBar.tsx',
  'ui/library/PinnedStrip.tsx',
  'ui/library/stacks/StackCard.tsx',
  'ui/page/items/Tile.tsx',
  'ui/page/items/HomeTag.tsx',
  'ui/views/FilmView.tsx',
  'ui/faces/Catalog.tsx',
  'ui/faces/Editorial.tsx',
  'ui/faces/Kind.tsx',
  'ui/faces/Logo.tsx',
  'ui/faces/Lot.tsx',
  'ui/faces/LotChip.tsx',
  'ui/faces/NoteSnippet.tsx',
  'ui/faces/Paper.tsx',
  'ui/faces/Picture.tsx',
  'ui/faces/Placard.tsx',
  'ui/faces/SavedDate.tsx',
  'ui/faces/Site.tsx',
  'ui/faces/Video.tsx',
  'ui/faces/index.tsx',
];

interface Rule {
  file: string;
  selector: string;
  body: string;
}

/** Every innermost rule of a stylesheet, with the selectors of the blocks around it. */
export function rules(file: string, css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') {
      stack.push(text.slice(start, i).trim().split(';').pop()!.trim());
      start = i + 1;
    } else if (c === '}') {
      const selector = stack.pop() ?? '';
      const body = text.slice(start, i);
      if (!body.includes('{') && body.includes(':'))
        out.push({ file, selector: [...stack, selector].join(' >> '), body: body.trim() });
      start = i + 1;
    }
  }
  return out;
}

/** The stylesheets' rules that style a card's inside. */
function cardRules(): Rule[] {
  const sheets: [string, (selector: string) => boolean][] = [
    // Every face rule draws inside a card frame.
    ['styles/faces.css', () => true],
    [
      'styles.css',
      (s) => /\.card-(frame|img|bar|select|host|matte)|\.img-fade|\.film-frame|\.tile-lift/.test(s),
    ],
    ['styles/stacks.css', (s) => /\.stack-(count|print|top)/.test(s)],
    ['styles/tree.css', (s) => /\.home-tag/.test(s)],
  ];
  return sheets.flatMap(([file, mine]) => rules(file, read(file)).filter((r) => mine(r.selector)));
}

describe('card surfaces', () => {
  it('reads the rules it checks', () => {
    const all = cardRules();
    expect(all.some((r) => r.selector.includes('.card-bar'))).toBe(true);
    expect(all.some((r) => r.selector.includes('.img-fade'))).toBe(true);
    expect(all.some((r) => r.selector.includes('.stack-count'))).toBe(true);
    expect(all.some((r) => r.selector.includes('.home-tag'))).toBe(true);
    expect(all.some((r) => r.file === 'styles/faces.css')).toBe(true);
  });

  it('no card part blurs what is under it (no backdrop filter inside a card frame)', () => {
    const all = cardRules();
    // A card-scoped rule that turns a shared component's blur off covers it (the collection tag's
    // rule in tree.css is the page's; in a card the corner row's rule in faces.css wins).
    const off = all
      .filter((r) => /backdrop-filter:\s*none/.test(r.body))
      .map((r) => r.selector.split(/\s+/).pop()!);
    const css = all
      .filter((r) => /backdrop-filter:\s*(?!none)/.test(r.body))
      .filter(
        (r) =>
          !off.some(
            (o) =>
              r.selector.split(/\s+/).pop() === o.replace(/\.home-tag\.home-tag$/, '.home-tag'),
          ),
      )
      .map((r) => `${r.file}: ${r.selector}`);
    const tsx = CARD_TSX.flatMap((file) =>
      read(file)
        .split('\n')
        .map((line, i) => [line, i + 1] as const)
        .filter(([line]) => /backdrop-(blur|filter)|backdropFilter/.test(line))
        .map(([line, n]) => `${file}:${n}: ${line.trim().slice(0, 90)}`),
    );
    expect([...css, ...tsx]).toEqual([]);
  });

  it('no card picture zooms under the pointer', () => {
    const zooms = cardRules()
      .filter(
        (r) =>
          /:hover|:active/.test(r.selector) &&
          /\.card-img|\.tile-lift/.test(r.selector) &&
          /transform:[^;]*scale|(^|;|\s)scale:/.test(r.body),
      )
      .map((r) => `${r.file}: ${r.selector}`);
    expect(zooms).toEqual([]);
  });

  it('a picture fades in once and lets go (fill-mode backwards, never both)', () => {
    const fade = cardRules().filter(
      (r) => /(^|[\s,])\.img-fade(?![\w-])/.test(r.selector) && /animation/.test(r.body),
    );
    expect(fade.length).toBeGreaterThan(0);
    for (const r of fade) {
      expect(r.body, r.selector).not.toMatch(/animation(-fill-mode)?:[^;]*\bboth\b/);
      expect(r.body, r.selector).toMatch(/animation(-fill-mode)?:[^;]*\bbackwards\b/);
    }
  });
});

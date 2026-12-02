// Color palettes for a collection page (the user, 2026-11-12: "premake some color palettes for
// like text, header, background, etc ... it needs to be improved better out of the box"). A
// palette is a set that was picked together: the backdrop around the page, the document, its text,
// its headings and its accent. Picking one writes them in one style write (⌘Z takes it back); the
// backdrop too when the page has none, a plain color, or a gradient or pattern of the other tone (a
// dark document on a pale paper pattern clashes); a picture, or a backdrop of the palette's own
// tone, stays. Every palette's text reads on its document at 7:1, its headings and accent at 4.5:1
// (page_palettes.test.ts).
import { backdropDark, type PagePatch, type PageStyle } from './style';

export interface Palette {
  id: string;
  /** Message key of its name. */
  name: string;
  dark: boolean;
  /** The backdrop color around the document. */
  ground: string;
  doc: string;
  text: string;
  heading: string;
  accent: string;
}

const palette = (id: string, dark: boolean, c: Omit<Palette, 'id' | 'name' | 'dark'>): Palette => ({
  id,
  name: `pagePalette.${id}`,
  dark,
  ...c,
});

export const PALETTES: readonly Palette[] = [
  palette('paper', false, {
    ground: '#e9e3d6',
    doc: '#fbf8f1',
    text: '#2e2a23',
    heading: '#191611',
    accent: '#8a4b1f',
  }),
  palette('mist', false, {
    ground: '#dde5ed',
    doc: '#f6f9fc',
    text: '#22303e',
    heading: '#0f1d2c',
    accent: '#1d65a0',
  }),
  palette('sage', false, {
    ground: '#dbe4d9',
    doc: '#f5f8f3',
    text: '#26332b',
    heading: '#13231a',
    accent: '#2c7048',
  }),
  palette('blush', false, {
    ground: '#efdcd8',
    doc: '#fdf6f4',
    text: '#3d252b',
    heading: '#2a1219',
    accent: '#a8335a',
  }),
  palette('lavender', false, {
    ground: '#e4dff1',
    doc: '#f9f7fd',
    text: '#2d2842',
    heading: '#1b1531',
    accent: '#6243c4',
  }),
  palette('butter', false, {
    ground: '#f1e6c2',
    doc: '#fffbec',
    text: '#3b3014',
    heading: '#271e07',
    accent: '#9a5408',
  }),
  palette('ink', true, {
    ground: '#0c0d0f',
    doc: '#17191d',
    text: '#e4e2dd',
    heading: '#ffffff',
    accent: '#f0a35e',
  }),
  palette('midnight', true, {
    ground: '#090f1d',
    doc: '#121a2b',
    text: '#d9e1f0',
    heading: '#f5f8fe',
    accent: '#80a8ff',
  }),
  palette('forest', true, {
    ground: '#0a140f',
    doc: '#121f18',
    text: '#d8e6dc',
    heading: '#f2f8f3',
    accent: '#6fc092',
  }),
  palette('espresso', true, {
    ground: '#130d0a',
    doc: '#1f1612',
    text: '#eadcd2',
    heading: '#fcf4ed',
    accent: '#e0925a',
  }),
  palette('plum', true, {
    ground: '#140e1b',
    doc: '#201828',
    text: '#e4dbee',
    heading: '#f9f4fe',
    accent: '#c59ce2',
  }),
  palette('slate', true, {
    ground: '#14171c',
    doc: '#1e232a',
    text: '#d8dde5',
    heading: '#f4f6f9',
    accent: '#5cc4bd',
  }),
];

/** The style write a palette pick makes on a page that shows `style`. */
export function palettePatch(id: string, style: PageStyle): PagePatch {
  const p = PALETTES.find((q) => q.id === id);
  if (!p) return {};
  const patch: PagePatch = {
    doc_color: p.doc,
    text_color: p.text,
    heading_color: p.heading,
    accent: p.accent,
  };
  const b = style.backdrop;
  const clashes = (b.kind === 'gradient' || b.kind === 'pattern') && backdropDark(style) !== p.dark;
  if (b.kind === 'none' || b.kind === 'color' || clashes) {
    patch.backdrop = { kind: 'color', value: p.ground, mode: 'immersive', blur: 0 };
  }
  return patch;
}

/** The palette a page shows now: its document, text, heading and accent are the palette's. */
export function currentPalette(style: PageStyle): string | null {
  const p = PALETTES.find(
    (q) =>
      style.docColor === q.doc &&
      style.textColor === q.text &&
      style.headingColor === q.heading &&
      style.accent === q.accent,
  );
  return p?.id ?? null;
}

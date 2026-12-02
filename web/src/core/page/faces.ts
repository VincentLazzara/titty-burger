// Card faces a collection page can choose per item kind (WP-10.27, contract C9; R-18, R-47;
// ADR-0015 §2). Home and the library views draw each kind with its Home face (HOME_FACES); a
// collection's page style may set another face per kind (`card_faces`), a caption style
// (`caption_style`) and the spacing of its rows (`spacing`). The faces themselves are drawn by
// `ui/faces/` (WP-10.22); this module is their vocabulary and its validation.

/** The kinds of item a face is chosen for. */
export const FACE_KINDS = ['image', 'link', 'note', 'text', 'product', 'lot', 'file'] as const;
export type FaceKind = (typeof FACE_KINDS)[number];

export const FACE_IDS = [
  'site',
  'plain',
  'polaroid',
  'slow_polaroid',
  'postcard',
  'glass',
  'placard',
  'editorial',
  'notepad',
  'journal',
  'sticky',
  'catalog',
  'ticket',
  'countdown',
] as const;
export type FaceId = (typeof FACE_IDS)[number];

/** The faces each kind may take (R-47), in the order Customize offers them. */
export const FACES: Readonly<Record<FaceKind, readonly FaceId[]>> = {
  image: ['plain', 'polaroid', 'slow_polaroid', 'postcard', 'glass'],
  link: ['site', 'placard', 'postcard', 'editorial', 'glass'],
  note: ['notepad', 'journal', 'sticky', 'placard'],
  text: ['placard', 'editorial', 'sticky', 'notepad'],
  product: ['catalog', 'editorial', 'polaroid'],
  lot: ['countdown', 'ticket', 'catalog'],
  file: ['placard', 'plain'],
};

/** The face Home gives each kind (R-18); "Library default" in Customize, and an unset kind's. */
export const HOME_FACES: Readonly<Record<FaceKind, FaceId>> = {
  image: 'glass',
  link: 'site',
  note: 'notepad',
  text: 'placard',
  product: 'catalog',
  lot: 'countdown',
  file: 'placard',
};

/** A page's faces: only the kinds it sets. */
export type CardFaces = Partial<Record<FaceKind, FaceId>>;

export const CAPTION_STYLES = ['plain', 'glass', 'placard', 'sticky'] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number];

/** The gap between a page's cards and rows, in px (R-47). */
export const SPACINGS = { compact: 12, regular: 20, airy: 32 } as const;
export type Spacing = keyof typeof SPACINGS;
export const SPACING_IDS = Object.keys(SPACINGS) as Spacing[];

const KIND_OF_TYPE: Record<string, FaceKind> = {
  image: 'image',
  snip: 'image',
  link: 'link',
  bookmark: 'link',
  article: 'link',
  video: 'link',
  note: 'note',
  text: 'text',
  product: 'product',
  auction: 'lot',
  file: 'file',
};

/** The face kind of an item, by its type; an unknown type with a URL is a link, else text. */
export function faceKind(item: object): FaceKind {
  const { type, url, source_url } = item as { type?: unknown; url?: unknown; source_url?: unknown };
  const kind = typeof type === 'string' ? KIND_OF_TYPE[type] : undefined;
  if (kind) return kind;
  return (typeof url === 'string' && url) || (typeof source_url === 'string' && source_url)
    ? 'link'
    : 'text';
}

/** The face a page draws a kind with: its own, else the Home face. */
export function faceFor(faces: CardFaces, kind: FaceKind): FaceId {
  return faces[kind] ?? HOME_FACES[kind];
}

/** A page's `card_faces` as stored, each kind's face valid for it; undefined when none is. */
export function readCardFaces(v: unknown): CardFaces | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const out: CardFaces = {};
  for (const kind of FACE_KINDS) {
    const face = r[kind];
    if (typeof face === 'string' && (FACES[kind] as readonly string[]).includes(face))
      out[kind] = face as FaceId;
  }
  return Object.keys(out).length ? out : undefined;
}

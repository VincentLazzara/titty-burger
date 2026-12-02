// link-preview: a small, dependency-free reader of a page head (WP-10.12, ADR-0013 §2). It
// tokenizes the <meta>, <link>, <base> and <title> tags before <body> and applies the same rules
// as the extension's parsePageMeta (extension/src/content/page_meta.ts): title, description,
// site name, theme color, canonical, preview images and icons, and the web manifest. chooseIcon
// ranks the icons as the extension's link_preview.ts does. WP-10.39: JSON-LD in the head gives a
// product's name (before <title>), its brand and its images (after Open Graph and Twitter); its
// offers (price, stock) are never read.

export interface PageImage {
  url: string;
  width: number | null;
  height: number | null;
}

export type IconRel = "icon" | "apple-touch-icon" | "mask-icon" | "manifest";

export interface PageIcon {
  url: string;
  rel: IconRel;
  /** Square sizes in px from `sizes`; [] when not given. */
  sizes: number[];
  /** `sizes="any"`: a scalable icon. */
  any: boolean;
  type: string | null;
  /** Manifest icons only. */
  purpose?: string[];
}

export interface PageMeta {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  themeColor: string | null;
  canonical: string | null;
  images: PageImage[];
  icons: PageIcon[];
  manifest: string | null;
  /** A product's brand from JSON-LD; null for anything else. */
  brand: string | null;
  /** What the page is and who made it, from JSON-LD and meta tags (WP-10.55). */
  facts: PageFacts;
}

/** What a page is, from its own markup: JSON-LD @type first, then og:type. */
export const PAGE_FACT_KINDS = [
  "article",
  "recipe",
  "product",
  "book",
  "movie",
  "video",
  "music",
] as const;
export type PageFactKind = typeof PAGE_FACT_KINDS[number];

/**
 * A page's facts for the reading card and kind detection (WP-10.55; the user, 2026-11-13: "have it extract the
 * name, author, website name, min read, etc."). Only what the page says about itself: a field it does not state is
 * null (the model fills gaps later, marked as its guess).
 */
export interface PageFacts {
  kind: PageFactKind | null;
  author: string | null;
  /** ISO 8601. */
  published: string | null;
  section: string | null;
  /** Minutes to read (articles: timeRequired, else wordCount / 230) or to make (recipes: totalTime). */
  minutes: number | null;
  wordCount: number | null;
  /** Recipes: the number of ingredients and the yield, as written. */
  ingredients: number | null;
  yield: string | null;
  /** Books: the ISBN. Films and albums: the year. */
  isbn: string | null;
  year: number | null;
}

const NO_FACTS: PageFacts = {
  kind: null,
  author: null,
  published: null,
  section: null,
  minutes: null,
  wordCount: null,
  ingredients: null,
  yield: null,
  isbn: null,
  year: null,
};

export interface Manifest {
  name: string | null;
  shortName: string | null;
  themeColor: string | null;
  icons: PageIcon[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** Decodes character references once (`&amp;amp;` stays `&amp;`, as a browser shows it). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X"
        ? parseInt(e.slice(2), 16)
        : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Trimmed text with collapsed whitespace; null when empty. */
export function clean(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/\s+/g, " ").trim();
  return s || null;
}

/** An absolute http(s) URL, or null (script, blob and data URLs too). */
export function absoluteUrl(
  raw: string | null | undefined,
  base: string,
): string | null {
  const s = clean(raw);
  if (!s || /^(data|blob|javascript):/i.test(s)) return null;
  try {
    const u = new URL(s, base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const NAMED_COLORS: Record<string, string> = {
  white: "#ffffff",
  black: "#000000",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  navy: "#000080",
  orange: "#ffa500",
  purple: "#800080",
  teal: "#008080",
  maroon: "#800000",
  yellow: "#ffff00",
};

/** A CSS color as #rrggbb (hex, rgb()/rgba(), common names); else null. */
export function normalizeColor(raw: string | null | undefined): string | null {
  const s = raw?.trim().toLowerCase();
  if (!s) return null;
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) {
      return `#${[...hex.slice(0, 3)].map((c) => c + c).join("")}`;
    }
    if (hex.length === 6 || hex.length === 8) return `#${hex.slice(0, 6)}`;
    return null;
  }
  const rgb = /^rgba?\(\s*([^)]*)\)$/.exec(s)?.[1];
  if (!rgb) return null;
  const channels = rgb.split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(
    (part) => {
      const pct = part.endsWith("%");
      const n = Number(pct ? part.slice(0, -1) : part);
      if (!Number.isFinite(n)) return NaN;
      return pct ? (n / 100) * 255 : n;
    },
  );
  if (channels.length !== 3 || channels.some((c) => !(c >= 0 && c <= 255))) {
    return null;
  }
  return `#${
    channels.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")
  }`;
}

interface Tag {
  name: string;
  attrs: Map<string, string>;
}

/**
 * The most text headTags reads. A head's tags come early; inline scripts and styles before them
 * rarely reach this, and the cap bounds the work on any page (the handler reads up to 2 MB).
 */
export const HEAD_MAX_CHARS = 1024 * 1024;

/** Elements whose text is not markup: a `<meta>` inside one is not read. */
const RAW_TEXT = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "textarea",
]);
const READ = new Set(["meta", "link", "base"]);
const closers = new Map<string, RegExp>();

/** HTML whitespace: tab, LF, FF, CR, space. */
const space = (c: number) =>
  c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
const letter = (c: number) =>
  (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);

/** The first `</name\s*>` at or after `from`: where it starts and ends; null when none. */
function closeOf(
  html: string,
  name: string,
  from: number,
): { start: number; end: number } | null {
  let re = closers.get(name);
  if (!re) {
    re = new RegExp(`</${name}\\s*>`, "gi");
    closers.set(name, re);
  }
  re.lastIndex = from;
  const m = re.exec(html);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/**
 * A start or end tag's name and attributes from `i` (just after `<` or `</`), as the HTML
 * tokenizer reads them: a quote opens a value only after `=`, and a `>` inside a quoted value
 * does not end the tag. `end` is the index after `>`, or -1 when the text ends inside the tag
 * (a browser drops that tag and reads nothing after it).
 */
function readTag(
  html: string,
  i: number,
): { name: string; attrs: Map<string, string>; end: number } {
  const n = html.length;
  let k = i;
  while (k < n) {
    const c = html.charCodeAt(k);
    if (space(c) || c === 0x2f || c === 0x3e) break; // '/', '>'
    k++;
  }
  const name = html.slice(i, k).toLowerCase();
  const attrs = new Map<string, string>();
  for (;;) {
    while (k < n && (space(html.charCodeAt(k)) || html[k] === "/")) k++;
    if (k >= n) return { name, attrs, end: -1 };
    if (html[k] === ">") return { name, attrs, end: k + 1 };
    const from = k++; // a first '=' is part of the name
    while (k < n) {
      const c = html.charCodeAt(k);
      if (space(c) || c === 0x2f || c === 0x3e || c === 0x3d) break; // '/', '>', '='
      k++;
    }
    const attr = html.slice(from, k).toLowerCase();
    let j = k;
    while (j < n && space(html.charCodeAt(j))) j++;
    let value = "";
    if (html[j] === "=") {
      j++;
      while (j < n && space(html.charCodeAt(j))) j++;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        if (close < 0) return { name, attrs, end: -1 };
        value = html.slice(j + 1, close);
        k = close + 1;
      } else {
        const v = j;
        while (j < n && !space(html.charCodeAt(j)) && html[j] !== ">") j++;
        value = html.slice(v, j);
        k = j;
      }
    }
    // The first wins, as in a browser.
    if (!attrs.has(attr)) attrs.set(attr, value);
  }
}

/**
 * The head's tags and its title, in document order, in one pass over at most HEAD_MAX_CHARS.
 * Comments, scripts, styles and templates are skipped, so a `<meta>` inside a script string is
 * not read; reading stops at <body>. Every step moves forward, so the work is linear in the text.
 */
export function headTags(
  input: string,
): { tags: Tag[]; title: string | null; jsonLd: string[] } {
  const html = input.length > HEAD_MAX_CHARS
    ? input.slice(0, HEAD_MAX_CHARS)
    : input;
  const n = html.length;
  const tags: Tag[] = [];
  const jsonLd: string[] = [];
  let title: string | null = null;
  /** No `</title>` after this point: an unclosed <title> is skipped, not read to the end. */
  let titleCloses = true;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    i = lt + 1;
    if (html.startsWith("!--", i)) {
      // `<!-->` and `<!--->` end at once (abrupt closing of an empty comment, as a browser does).
      if (html[i + 3] === ">") {
        i += 4;
        continue;
      }
      if (html.startsWith("->", i + 3)) {
        i += 5;
        continue;
      }
      const end = html.indexOf("-->", i + 3);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const closing = html[i] === "/";
    const at = closing ? i + 1 : i;
    if (!letter(html.charCodeAt(at))) continue; // text, <!doctype>, <?xml?>
    const tag = readTag(html, at);
    if (tag.end < 0) break;
    i = tag.end;
    if (closing) continue;
    const { name } = tag;
    if (name === "body") break;
    if (RAW_TEXT.has(name)) {
      const close = closeOf(html, name, i);
      if (!close) break;
      const type = (tag.attrs.get("type") ?? "").trim().toLowerCase();
      if (
        name === "script" && type === "application/ld+json" &&
        jsonLd.length < JSON_LD_MAX
      ) {
        jsonLd.push(html.slice(i, close.start));
      }
      i = close.end;
    } else if (name === "title") {
      const close = titleCloses ? closeOf(html, "title", i) : null;
      if (!close) {
        titleCloses = false;
        continue;
      }
      title ??= clean(decodeEntities(html.slice(i, close.start)));
      i = close.end;
    } else if (READ.has(name)) {
      for (const [k, v] of tag.attrs) tag.attrs.set(k, decodeEntities(v));
      tags.push({ name, attrs: tag.attrs });
    }
  }
  return { tags, title, jsonLd };
}

/** JSON-LD blocks read from one head, and the longest one parsed. */
const JSON_LD_MAX = 8;
const JSON_LD_MAX_CHARS = 256 * 1024;

type Json = Record<string, unknown>;

/** Every object in a JSON-LD document: the top level, arrays and `@graph`. */
function ldObjects(value: unknown, out: Json[] = [], depth = 0): Json[] {
  if (depth > 4 || out.length > 64) return out;
  if (Array.isArray(value)) {
    for (const v of value) ldObjects(v, out, depth + 1);
  } else if (value && typeof value === "object") {
    const o = value as Json;
    out.push(o);
    if (o["@graph"]) ldObjects(o["@graph"], out, depth + 1);
  }
  return out;
}

const ldTypes = (o: Json): string[] =>
  (Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.toLowerCase());

const ldText = (v: unknown): string | null =>
  typeof v === "string"
    ? clean(decodeEntities(v))
    : v && typeof v === "object" && typeof (v as Json).name === "string"
    ? clean(decodeEntities((v as Json).name as string))
    : null;

function ldImages(v: unknown, base: string): string[] {
  const list = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const x of list.slice(0, 6)) {
    const raw = typeof x === "string"
      ? x
      : x && typeof x === "object"
      ? ((x as Json).url ?? (x as Json).contentUrl)
      : null;
    const u = typeof raw === "string" ? absoluteUrl(raw, base) : null;
    if (u) out.push(u);
  }
  return out;
}

/**
 * The page metadata JSON-LD holds: a product's name and brand, and the images of the product or
 * else of the first thing with any. Offers (price, availability) are never read.
 */
function ldParse(blocks: string[]): Json[] {
  const objects: Json[] = [];
  for (const block of blocks) {
    if (block.length > JSON_LD_MAX_CHARS) continue;
    try {
      ldObjects(JSON.parse(block), objects);
    } catch {
      // Not JSON: skipped, as a browser's structured-data reader skips it.
    }
  }
  return objects;
}

export function readJsonLd(
  blocks: string[],
  base: string,
): { name: string | null; brand: string | null; images: string[] } {
  const objects = ldParse(blocks);
  const product = objects.find((o) =>
    ldTypes(o).some((t) =>
      t === "product" || t === "individualproduct" || t === "productmodel"
    )
  );
  const pictured = product?.image ? product : objects.find((o) => o.image);
  return {
    name: product ? ldText(product.name) : null,
    brand: product ? ldText(product.brand) : null,
    images: pictured ? ldImages(pictured.image, base) : [],
  };
}

// JSON-LD @types per kind, most specific first (a recipe page often also carries an Article).
const LD_KINDS: [PageFactKind, string[]][] = [
  ["recipe", ["recipe"]],
  ["book", ["book"]],
  ["movie", ["movie", "tvseries", "tvepisode", "tvseason"]],
  ["music", ["musicalbum", "musicrecording", "musicplaylist"]],
  ["product", ["product", "individualproduct", "productmodel"]],
  ["article", [
    "article",
    "newsarticle",
    "blogposting",
    "report",
    "scholarlyarticle",
    "techarticle",
    "analysisnewsarticle",
    "opinionnewsarticle",
    "reviewnewsarticle",
    "reportagenewsarticle",
    "socialmediaposting",
    "liveblogposting",
  ]],
  ["video", ["videoobject"]],
];

const OG_KINDS: Record<string, PageFactKind> = {
  article: "article",
  book: "book",
  "books.book": "book",
  product: "product",
  "og:product": "product",
  "video.movie": "movie",
  "video.tv_show": "movie",
  "video.episode": "movie",
  "video.other": "video",
  "music.song": "music",
  "music.album": "music",
  "music.playlist": "music",
};

/** Minutes in an ISO 8601 duration ("PT1H20M", "P0DT25M"), or null. */
export function isoMinutes(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m =
    /^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i
      .exec(v.trim());
  if (!m || !m.slice(1).some(Boolean)) return null;
  const total = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 +
    Number(m[3] ?? 0) + Number(m[4] ?? 0) / 60;
  return total > 0 && total < 100_000 ? Math.max(1, Math.round(total)) : null;
}

/** People's names in a JSON-LD author or creator: a string, a Person, or a list; two at most. */
function ldPeople(v: unknown): string | null {
  const list = (Array.isArray(v) ? v : [v]).map((x) => ldText(x))
    .filter((x): x is string => !!x && !/^https?:\/\//i.test(x));
  if (!list.length) return null;
  const names = [...new Set(list)].slice(0, 2);
  return names.join(" and ").slice(0, 120);
}

/** An ISO time from a date string, or null. */
function isoTime(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v.trim());
  if (!Number.isFinite(t)) return null;
  // A year Postgres cannot store as timestamptz would refuse the whole item write.
  const year = new Date(t).getUTCFullYear();
  return year >= 1000 && year <= 2999 ? new Date(t).toISOString() : null;
}

/** "By Jane Doe" in a byline meta, without the "By". */
const byline = (v: string | null) =>
  v ? v.replace(/^\s*by\s+/i, "").trim().slice(0, 120) || null : null;

/**
 * What a page says it is (WP-10.55): the most specific JSON-LD thing (or og:type), its author, publish date, section,
 * minutes, and a recipe's, book's or film's own details. `meta(key)` reads a meta tag.
 */
export function pageFacts(
  objects: Json[],
  meta: (...keys: string[]) => string | null,
): PageFacts {
  let kind: PageFactKind | null = null;
  let main: Json | undefined;
  for (const [k, types] of LD_KINDS) {
    main = objects.find((o) => ldTypes(o).some((t) => types.includes(t)));
    if (main) {
      kind = k;
      break;
    }
  }
  if (!kind) kind = OG_KINDS[(meta("og:type") ?? "").toLowerCase()] ?? null;
  const o = main ?? {};
  const words = typeof o.wordCount === "number"
    ? o.wordCount
    : Number.parseInt(String(o.wordCount ?? ""), 10);
  const wordCount = Number.isFinite(words) && words > 0
    ? Math.round(words)
    : null;
  const author = ldPeople(o.author) ?? ldPeople(o.creator) ??
    byline(
      meta(
        "author",
        "article:author",
        "parsely-author",
        "sailthru.author",
        "byl",
        "dc.creator",
      )
        ?.replace(/^https?:\/\/\S+$/i, "") || null,
    );
  const published = isoTime(o.datePublished) ?? isoTime(o.dateCreated) ??
    isoTime(
      meta(
        "article:published_time",
        "og:article:published_time",
        "date",
        "dc.date",
      ),
    );
  const sectionRaw = Array.isArray(o.articleSection)
    ? o.articleSection[0]
    : o.articleSection;
  const section = ldText(sectionRaw)?.slice(0, 60) ??
    meta("article:section")?.slice(0, 60) ?? null;
  let minutes: number | null = null;
  if (kind === "recipe") {
    minutes = isoMinutes(o.totalTime) ??
      ((isoMinutes(o.prepTime) ?? 0) + (isoMinutes(o.cookTime) ?? 0) || null);
  } else {
    minutes = isoMinutes(o.timeRequired) ??
      (wordCount ? Math.max(1, Math.round(wordCount / 230)) : null);
  }
  const ingredients = kind === "recipe" && Array.isArray(o.recipeIngredient)
    ? o.recipeIngredient.length || null
    : null;
  const yieldRaw = Array.isArray(o.recipeYield)
    ? o.recipeYield[0]
    : o.recipeYield;
  const yieldText = kind === "recipe" &&
      (typeof yieldRaw === "string" || typeof yieldRaw === "number")
    ? String(yieldRaw).trim().slice(0, 40) || null
    : null;
  const isbn = kind === "book" && typeof o.isbn === "string"
    ? o.isbn.replace(/[^0-9Xx]/g, "").slice(0, 13) || null
    : null;
  const yearOf =
    (kind === "movie" || kind === "music" || kind === "book") && published
      ? new Date(published).getUTCFullYear()
      : null;
  return {
    ...NO_FACTS,
    kind,
    author,
    published,
    section,
    minutes,
    wordCount,
    ingredients,
    yield: yieldText,
    isbn,
    year: yearOf,
  };
}

function sizesOf(raw: string | undefined): { sizes: number[]; any: boolean } {
  const tokens = (raw ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const sizes: number[] = [];
  for (const token of tokens) {
    const m = /^(\d+)x(\d+)$/.exec(token);
    if (m) sizes.push(Math.max(Number(m[1]), Number(m[2])));
  }
  return { sizes, any: tokens.includes("any") };
}

function relOf(raw: string | undefined): IconRel | null {
  const tokens = new Set((raw ?? "").toLowerCase().split(/\s+/));
  if (
    tokens.has("apple-touch-icon") || tokens.has("apple-touch-icon-precomposed")
  ) return "apple-touch-icon";
  if (tokens.has("mask-icon")) return "mask-icon";
  if (tokens.has("icon")) return "icon";
  return null;
}

const positive = (raw: string | undefined): number | null => {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Reads a page's head. `url` is the page address (after redirects). */
export function parsePageMeta(html: string, url: string): PageMeta {
  const { tags, title, jsonLd } = headTags(html);
  const baseTag = tags.find((t) => t.name === "base" && t.attrs.has("href"));
  const base = absoluteUrl(baseTag?.attrs.get("href"), url) ?? url;
  const metas = tags.filter((t) => t.name === "meta" && t.attrs.has("content"));
  const keyOf = (t: Tag) =>
    (t.attrs.get("property") ?? t.attrs.get("name") ?? "").trim()
      .toLowerCase();
  const first = (...keys: string[]): string | null => {
    for (const key of keys) {
      for (const t of metas) {
        if (keyOf(t) !== key) continue;
        const v = clean(t.attrs.get("content"));
        if (v) return v;
      }
    }
    return null;
  };
  const links = tags.filter((t) => t.name === "link" && t.attrs.has("href"));
  const link = (rel: string): string | null => {
    for (const t of links) {
      const tokens = (t.attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
      if (!tokens.includes(rel)) continue;
      const href = absoluteUrl(t.attrs.get("href"), base);
      if (href) return href;
    }
    return null;
  };

  // og:image with its structured properties; the https copy wins.
  type OgImage = Omit<PageImage, "url"> & {
    url: string | null;
    secure: string | null;
  };
  const og: OgImage[] = [];
  let current: OgImage | null = null;
  for (const t of metas) {
    const key = keyOf(t);
    if (!key.startsWith("og:image")) continue;
    const value = t.attrs.get("content") ?? "";
    const starts = key === "og:image" || key === "og:image:url";
    if (starts || (key === "og:image:secure_url" && !current)) {
      current = { url: null, secure: null, width: null, height: null };
      og.push(current);
    }
    if (!current) continue;
    if (starts) current.url = absoluteUrl(value, base);
    else if (key === "og:image:secure_url") {
      current.secure = absoluteUrl(value, base);
    } else if (key === "og:image:width") current.width = positive(value);
    else if (key === "og:image:height") current.height = positive(value);
  }
  const images: PageImage[] = [];
  const seen = new Set<string>();
  const add = (image: PageImage) => {
    if (seen.has(image.url)) return;
    seen.add(image.url);
    images.push(image);
  };
  for (const { secure, url: plain, width, height } of og) {
    const final = secure ?? plain;
    if (final) add({ url: final, width, height });
  }
  for (const t of metas) {
    const key = keyOf(t);
    if (key !== "twitter:image" && key !== "twitter:image:src") continue;
    const u = absoluteUrl(t.attrs.get("content"), base);
    if (u) add({ url: u, width: null, height: null });
  }
  const imageSrc = link("image_src");
  if (imageSrc) add({ url: imageSrc, width: null, height: null });
  const ld = readJsonLd(jsonLd, base);
  for (const u of ld.images) add({ url: u, width: null, height: null });
  const facts = pageFacts(ldParse(jsonLd), first);

  const icons: PageIcon[] = [];
  const known = new Set<string>();
  for (const t of links) {
    const rel = relOf(t.attrs.get("rel"));
    const href = rel ? absoluteUrl(t.attrs.get("href"), base) : null;
    if (!rel || !href || known.has(`${rel} ${href}`)) continue;
    known.add(`${rel} ${href}`);
    icons.push({
      url: href,
      rel,
      ...sizesOf(t.attrs.get("sizes")),
      type: clean(t.attrs.get("type"))?.toLowerCase() ?? null,
    });
  }

  const themeColor = metas.filter((t) => keyOf(t) === "theme-color")
    .map((t) => normalizeColor(t.attrs.get("content"))).find(Boolean) ?? null;
  return {
    url,
    title: first("og:title", "twitter:title") ?? ld.name ?? title,
    description: first("description", "og:description", "twitter:description"),
    siteName: first(
      "og:site_name",
      "application-name",
      "apple-mobile-web-app-title",
    ),
    themeColor,
    canonical: link("canonical") ?? absoluteUrl(first("og:url"), base),
    images,
    icons,
    manifest: link("manifest"),
    brand: ld.brand,
    facts,
  };
}

/** A web app manifest's name, theme color and icons (resolved against it). */
export function parseManifest(json: unknown, manifestUrl: string): Manifest {
  const m =
    (json && typeof json === "object" && !Array.isArray(json)
      ? json
      : {}) as Record<string, unknown>;
  const icons: PageIcon[] = [];
  for (const entry of Array.isArray(m.icons) ? (m.icons as unknown[]) : []) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const url = typeof e.src === "string"
      ? absoluteUrl(e.src, manifestUrl)
      : null;
    if (!url) continue;
    const purpose = (typeof e.purpose === "string" ? e.purpose : "any")
      .toLowerCase().split(/\s+/).filter(Boolean);
    icons.push({
      url,
      rel: "manifest",
      ...sizesOf(typeof e.sizes === "string" ? e.sizes : undefined),
      type: typeof e.type === "string"
        ? (clean(e.type)?.toLowerCase() ?? null)
        : null,
      purpose: purpose.length ? purpose : ["any"],
    });
  }
  const text = (v: unknown) => (typeof v === "string" ? clean(v) : null);
  return {
    name: text(m.name),
    shortName: text(m.short_name),
    themeColor: normalizeColor(
      typeof m.theme_color === "string" ? m.theme_color : null,
    ),
    icons,
  };
}

const LARGE_ICON = 64;
const TOUCH_ICON_SIZE = 180;

const largest = (icon: PageIcon): number =>
  icon.sizes.length
    ? Math.max(...icon.sizes)
    : icon.rel === "apple-touch-icon"
    ? TOUCH_ICON_SIZE
    : 0;

const isSvg = (icon: PageIcon): boolean =>
  icon.any || icon.type === "image/svg+xml" ||
  /\.svgz?(?:[?#]|$)/i.test(icon.url);

function tier(icon: PageIcon): number {
  if (icon.rel === "mask-icon") return 7;
  if (icon.rel === "apple-touch-icon") return 1;
  const large = largest(icon) >= LARGE_ICON;
  if (icon.rel === "manifest") {
    const any = icon.purpose?.includes("any") ?? true;
    if (large || isSvg(icon)) return any ? 3 : 4;
    return 6;
  }
  return large || isSvg(icon) ? 2 : 5;
}

/** No icon on the page looks sharp: its web manifest may have better ones. */
export function needsManifest(icons: PageIcon[]): boolean {
  return !icons.some((icon) => tier(icon) <= 2);
}

/** Icon URLs to try, best first, ending with /favicon.ico (link_preview.ts). */
export function chooseIcon(
  icons: PageIcon[],
  manifestIcons: PageIcon[],
  pageUrl: string,
): string[] {
  const ranked = [...icons, ...manifestIcons]
    .map((icon, order) => ({
      icon,
      order,
      tier: tier(icon),
      size: largest(icon),
    }))
    .sort((a, b) => a.tier - b.tier || b.size - a.size || a.order - b.order)
    .map((r) => r.icon.url);
  try {
    ranked.push(new URL("/favicon.ico", pageUrl).href);
  } catch {
    // Not a URL: no fallback.
  }
  return [...new Set(ranked)];
}

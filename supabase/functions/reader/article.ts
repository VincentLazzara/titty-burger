// Article HTML for reader: extraction, sanitizing, plain text and image references. A port of the
// worker's worker/saver_worker/handlers/article.py, with Readability (on a linkedom DOM) in place of
// trafilatura. Everything here is synchronous and free of I/O.
//
// The stored `article_html` is a sanitized fragment (docs/dev-plan/03, "Archive output"). Its images
// are `<img src="saver-asset://<asset_id>" alt="...">`: an `article_image` asset of the same item.
// The sanitizer never serializes the parsed DOM: it builds a small tree of allowed tags and
// attributes, and `toHtml` writes it out with every text and attribute value escaped, so nothing
// the page sent (scripts, event handlers, styles, forms, javascript: and data: URLs) can reach the
// output.

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

export const ASSET_SCHEME = "saver-asset";
const WEB_SCHEMES = new Set(["http:", "https:"]);
const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));
const ALLOWED_TAGS = words(
  "a abbr article aside b blockquote br caption cite code col colgroup dd del details div dl dt " +
    "em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp section " +
    "small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr",
);
/** Removed together with their content: scripts, styles, the document title and embedded objects. */
const DROPPED_WITH_CONTENT = words(
  "script style title noscript template svg math iframe object embed canvas audio video select " +
    "textarea form button",
);
const BLOCK_TAGS = words(
  "address article aside blockquote br caption dd details div dl dt figcaption figure h1 h2 h3 " +
    "h4 h5 h6 hr li ol p pre section summary table tr ul",
);
const CELL_TAGS = words("td th");
const VOID_TAGS = words("br col hr img wbr");
const SCOPES = words("row col rowgroup colgroup");

/** A page with fewer words is not an article (the empty shell of a single-page app). */
export const MIN_PAGE_WORDS = 25;
/** Deeper markup is refused. Real articles stay far below this. */
export const MAX_DEPTH = 512;
/**
 * A page nested deeper than READABILITY_MAX_DEPTH, or whose elements' depths add up to more than
 * READABILITY_MAX_DEPTH_SUM, is not given to Readability: it walks every element's ancestors, so
 * its work grows with the depth sum, and faster than the square of the depth (600 levels of `<div>`
 * take seconds, 200 about 100 ms; 20,000 elements 100 deep take 1.2 s). Real pages stay far below
 * both (a long Wikipedia article: depth 25, sum 125,000; the nytimes.com front page: 46, 131,000);
 * at the limits the extraction takes about 600 ms here.
 */
export const READABILITY_MAX_DEPTH = 200;
export const READABILITY_MAX_DEPTH_SUM = 300_000;
export const BYLINE_LIMIT = 200;
/**
 * The HTML parsed (after scripts, styles, SVG and comments are cut out) is cut at PARSE_MAX_CHARS
 * characters, before its PARSE_MAX_TAGS + 1st start tag or before its PARSE_MAX_AMPERSANDS + 1st
 * `&`, whichever comes first. The parse and Readability cost time and memory per node, and
 * linkedom makes a text node of every character reference: 20,000 small elements take about 300
 * ms and 60 MB here, within the hosted 2 s of CPU and 256 MB. A long Wikipedia article cut at 1 MB
 * has about 8,500 start tags and 2,000 `&`; the Guardian's front page 5,000 and 15,000.
 */
export const PARSE_MAX_CHARS = 1024 * 1024;
export const PARSE_MAX_TAGS = 20_000;
export const PARSE_MAX_AMPERSANDS = 40_000;
const ALT_MAX = 1000;
/** Recipe JSON-LD read (link-preview/parse.ts's limits). */
const JSON_LD_MAX = 8;
const JSON_LD_MAX_CHARS = 256 * 1024;
export const RECIPE_MAX_LINES = 100;
const RECIPE_LINE_MAX = 1000;

/** The sanitized tree: allowed tags with allowed attributes, and text. */
export interface Element {
  tag: string;
  attrs: [string, string][];
  children: Child[];
}
export type Child = Element | string;

export interface Article {
  /** A `div` holding the article. Links and image URLs are absolute. */
  root: Element;
  byline: string | null;
}

/** The DOM surface read here (linkedom's nodes). */
interface DomNode {
  nodeType: number;
  localName?: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
  getAttribute?(name: string): string | null;
}
interface DomDocument extends DomNode {
  querySelectorAll(selector: string): ArrayLike<DomNode>;
  querySelector(selector: string): DomNode | null;
}

class TooDeep extends Error {}

/** A linkedom document (its types assume the DOM lib, which Deno does not load). */
const parseDocument = (html: string): DomDocument =>
  (parseHTML(html) as unknown as { document: DomDocument }).document;

const ELEMENT = 1;
const TEXT = 3;

function absolute(
  raw: string | null | undefined,
  base: string | null,
  schemes: Set<string>,
): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let url: URL;
  try {
    url = base ? new URL(value, base) : new URL(value);
  } catch {
    return null;
  }
  return schemes.has(url.protocol) ? url.href : null;
}

function attributes(
  tag: string,
  node: DomNode,
  base: string | null,
): [string, string][] {
  const get = (name: string) => node.getAttribute?.(name) ?? null;
  const out: [string, string][] = [];
  const int = (name: string, re = /^\d{1,4}$/) => {
    const v = get(name)?.trim();
    if (v && re.test(v)) out.push([name, v]);
  };
  if (tag === "a") {
    const href = absolute(get("href"), base, LINK_SCHEMES);
    if (href) out.push(["href", href]);
  } else if (tag === "img") {
    const src = absolute(get("src"), base, WEB_SCHEMES);
    if (src) out.push(["src", src]);
    const alt = get("alt");
    if (alt) out.push(["alt", alt.slice(0, ALT_MAX)]);
  } else if (tag === "ol") {
    int("start", /^-?\d{1,6}$/);
  } else if (tag === "td" || tag === "th") {
    int("colspan");
    int("rowspan");
    const scope = get("scope")?.trim().toLowerCase();
    if (tag === "th" && scope && SCOPES.has(scope)) out.push(["scope", scope]);
  } else if (tag === "time") {
    const v = get("datetime")?.trim();
    if (v && v.length <= 64) out.push(["datetime", v]);
  }
  return out;
}

/**
 * The allow-listed children of a node. A tag that is not allowed is unwrapped (its content kept),
 * except the DROPPED_WITH_CONTENT ones. A link without a usable href is unwrapped; an image
 * without an http(s) src is dropped. Throws TooDeep past MAX_DEPTH.
 */
function sanitizeChildren(
  node: DomNode,
  base: string | null,
  depth = 0,
): Child[] {
  if (depth > MAX_DEPTH) throw new TooDeep();
  const out: Child[] = [];
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === TEXT) {
      const text = child.textContent ?? "";
      if (text) out.push(text);
      continue;
    }
    if (child.nodeType !== ELEMENT) continue; // comments, doctypes, processing instructions
    const tag = (child.localName ?? "").toLowerCase();
    if (DROPPED_WITH_CONTENT.has(tag)) continue;
    const kids = VOID_TAGS.has(tag)
      ? []
      : sanitizeChildren(child, base, depth + 1);
    if (!ALLOWED_TAGS.has(tag)) {
      out.push(...kids);
      continue;
    }
    const attrs = attributes(tag, child, base);
    if (tag === "img" && attrs[0]?.[0] !== "src") continue;
    if (tag === "a" && !attrs.length) {
      out.push(...kids);
      continue;
    }
    out.push({ tag, attrs, children: kids });
  }
  return out;
}

const escapeText = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

/** The tree as HTML. Links get rel="noopener noreferrer" (the worker's nh3 link_rel). */
export function toHtml(children: Child[]): string {
  let out = "";
  for (const c of children) {
    if (typeof c === "string") {
      out += escapeText(c);
      continue;
    }
    const attrs = c.tag === "a"
      ? [...c.attrs, ["rel", "noopener noreferrer"] as [string, string]]
      : c.attrs;
    out += `<${c.tag}${
      attrs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join("")
    }>`;
    if (!VOID_TAGS.has(c.tag)) out += `${toHtml(c.children)}</${c.tag}>`;
  }
  return out;
}

/** Text of the article: one line per block, single spaces inside lines (article.py plain_text). */
export function plainText(root: Element): string {
  const parts: string[] = [];
  const walk = (el: Element) => {
    const block = BLOCK_TAGS.has(el.tag);
    parts.push(block ? "\n" : "");
    for (const c of el.children) {
      if (typeof c === "string") parts.push(c.replace(/\s+/g, " "));
      else walk(c);
    }
    parts.push(block ? "\n" : CELL_TAGS.has(el.tag) ? " " : "");
  };
  walk(root);
  return parts.join("").split("\n").map((l) => l.trim()).filter(Boolean)
    .join("\n");
}

export const wordCount = (text: string) =>
  text.split(/\s+/).filter(Boolean).length;

/** Distinct image URLs in document order. */
export function imageUrls(root: Element): string[] {
  const seen = new Set<string>();
  const walk = (el: Element) => {
    for (const c of el.children) {
      if (typeof c === "string") continue;
      if (c.tag === "img") seen.add(c.attrs[0][1]);
      else walk(c);
    }
  };
  walk(root);
  return [...seen];
}

/**
 * The stored `article_html`: each image points at its asset (`url` -> `asset_id`). An image that
 * was not rehosted is removed, so the stored article never loads from the network and never shows
 * another image; a link left empty by that is removed too.
 */
export function finalHtml(root: Element, assets: Map<string, string>): string {
  const rewrite = (children: Child[]): Child[] => {
    const out: Child[] = [];
    for (const c of children) {
      if (typeof c === "string") {
        out.push(c);
        continue;
      }
      if (c.tag === "img") {
        const id = assets.get(c.attrs[0][1]);
        if (!id) continue;
        const alt = c.attrs.find(([k]) => k === "alt");
        out.push({
          tag: "img",
          attrs: [["src", `${ASSET_SCHEME}://${id}`], ...(alt ? [alt] : [])],
          children: [],
        });
        continue;
      }
      const kids = rewrite(c.children);
      if (
        c.tag === "a" &&
        !kids.some((k) => typeof k !== "string" || k.trim())
      ) continue;
      out.push({ ...c, children: kids });
    }
    return out;
  };
  return toHtml(rewrite(root.children));
}

export function cleanByline(value: string | null | undefined): string | null {
  const text = (value ?? "").split(/\s+/).filter(Boolean).join(" ")
    .slice(0, BYLINE_LIMIT).trim();
  return text || null;
}

function metaByline(doc: DomDocument): string | null {
  for (const name of ["author", "byline"]) {
    for (const meta of Array.from(doc.querySelectorAll("meta[name]"))) {
      if (meta.getAttribute?.("name")?.toLowerCase() !== name) continue;
      const v = cleanByline(meta.getAttribute?.("content"));
      if (v) return v;
    }
  }
  return null;
}

function baseUrl(doc: DomDocument, pageUrl: string | null): string | null {
  const href = doc.querySelector("base[href]")?.getAttribute?.("href")?.trim();
  if (href) {
    try {
      return new URL(href, pageUrl ?? undefined).href;
    } catch {
      // A relative <base> without a page address: no base.
    }
  }
  return pageUrl?.trim() || null;
}

/** Where a script, style, inline SVG or comment opens. `\b` would also match `<svg-icon>`. */
const INERT_OPEN = /<(?:(script|style|svg)(?=[\s/>]|$)|!--)/gi;
const INERT_CLOSE: Record<string, RegExp> = {
  script: /<\/script(?=[\s/>]|$)/gi,
  style: /<\/style(?=[\s/>]|$)/gi,
  svg: /<\/svg(?=[\s/>]|$)/gi,
};
const COMMENT_CLOSE = /--!?>/g;
const LD_TYPE = /\btype\s*=\s*["']?application\/ld\+json\b/i;

interface Inert {
  /** "script", "style", "svg" or "comment". */
  name: string;
  start: number;
  /** After the region; the end of the text when it is not closed (a browser reads it to the end). */
  end: number;
  /** The opening tag, and the content between it and the closing tag (null when not closed). */
  open: string;
  body: string | null;
}

/**
 * The scripts, styles, inline SVG and comments of a page, in order, in one pass: each search
 * starts where the last one stopped, so the work is linear in the text whatever it holds (a
 * regex like `<script[\s\S]*?</script>` reads to the end once for every unclosed `<script`).
 * `<!-->` and `<!--->` end at once, as in a browser.
 */
function* inertRegions(html: string): Generator<Inert> {
  const n = html.length;
  const open = new RegExp(INERT_OPEN.source, "gi");
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const start = m.index;
    let region: Inert;
    if (!m[1]) {
      const at = start + 4;
      if (html[at] === ">") {
        region = { name: "comment", start, end: at + 1, open: "", body: "" };
      } else if (html.startsWith("->", at)) {
        region = { name: "comment", start, end: at + 2, open: "", body: "" };
      } else {
        COMMENT_CLOSE.lastIndex = at;
        const c = COMMENT_CLOSE.exec(html);
        region = c
          ? {
            name: "comment",
            start,
            end: c.index + c[0].length,
            open: "",
            body: html.slice(at, c.index),
          }
          : { name: "comment", start, end: n, open: "", body: null };
      }
    } else {
      const name = m[1].toLowerCase();
      const gt = html.indexOf(">", start);
      if (gt < 0) {
        region = { name, start, end: n, open: html.slice(start), body: null };
      } else {
        const close = INERT_CLOSE[name];
        close.lastIndex = gt + 1;
        const c = close.exec(html);
        const closeGt = c ? html.indexOf(">", c.index) : -1;
        region = {
          name,
          start,
          end: closeGt < 0 ? n : closeGt + 1,
          open: html.slice(start, gt + 1),
          body: c ? html.slice(gt + 1, c.index) : null,
        };
      }
    }
    yield region;
    if (region.end >= n) return;
    open.lastIndex = region.end;
  }
}

/** The JSON-LD blocks of a page, at most JSON_LD_MAX of at most JSON_LD_MAX_CHARS each. */
export function jsonLdBlocks(html: string): string[] {
  const out: string[] = [];
  for (const r of inertRegions(html)) {
    if (out.length >= JSON_LD_MAX) break;
    if (
      r.name === "script" && r.body !== null &&
      r.body.length <= JSON_LD_MAX_CHARS && LD_TYPE.test(r.open)
    ) out.push(r.body);
  }
  return out;
}

/**
 * The HTML that is parsed: without NUL characters, scripts, styles, inline SVG and comments (the
 * sanitizer drops them anyway; cutting them first keeps the parse cheap; an unclosed one cuts the
 * rest of the page), at most PARSE_MAX_CHARS characters, PARSE_MAX_TAGS start tags and
 * PARSE_MAX_AMPERSANDS `&`.
 */
export function parseable(html: string): string {
  const src = html.replace(/\0/g, "");
  const parts: string[] = [];
  let kept = 0;
  let at = 0;
  for (const r of inertRegions(src)) {
    parts.push(src.slice(at, r.start));
    kept += r.start - at;
    at = r.end;
    if (kept > PARSE_MAX_CHARS) break;
  }
  if (kept <= PARSE_MAX_CHARS) parts.push(src.slice(at));
  let lean = parts.join("");
  if (lean.length > PARSE_MAX_CHARS) lean = lean.slice(0, PARSE_MAX_CHARS);
  const node = /<[a-zA-Z]|&/g;
  let tags = 0;
  let amps = 0;
  for (let m = node.exec(lean); m; m = node.exec(lean)) {
    if (
      m[0] === "&" ? ++amps > PARSE_MAX_AMPERSANDS : ++tags > PARSE_MAX_TAGS
    ) return lean.slice(0, m.index);
  }
  return lean;
}

/**
 * Whether Readability can read the page in its CPU time: at most READABILITY_MAX_DEPTH deep, a
 * depth sum of at most READABILITY_MAX_DEPTH_SUM, and at most PARSE_MAX_TAGS elements (and a few
 * the parser adds). Readability's own maxElemsToParse counts getElementsByTagName("*"), which
 * linkedom answers with nothing. Iterative, so no depth overflows the stack.
 */
function readable(doc: DomNode): boolean {
  const stack: [DomNode, number][] = [[doc, 0]];
  let elements = 0;
  let sum = 0;
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== ELEMENT) continue;
      sum += depth + 1;
      if (
        depth + 1 > READABILITY_MAX_DEPTH || ++elements > PARSE_MAX_TAGS + 16 ||
        sum > READABILITY_MAX_DEPTH_SUM
      ) return false;
      stack.push([child, depth + 1]);
    }
  }
  return true;
}

function article(
  children: Child[],
  byline: string | null,
  minWords: number,
): Article | null {
  const root: Element = { tag: "div", attrs: [], children };
  return wordCount(plainText(root)) < minWords ? null : { root, byline };
}

/**
 * A Firefox snapshot: Readability HTML as a fragment or a document. The byline comes from
 * `<meta name="author">` or `<meta name="byline">`. Null when it holds no text or is too deep.
 */
export function fromSnapshot(
  html: string,
  sourceUrl: string | null,
): Article | null {
  const doc = parseDocument(parseable(html));
  try {
    return article(
      sanitizeChildren(doc, baseUrl(doc, sourceUrl)),
      metaByline(doc),
      1,
    );
  } catch (e) {
    if (e instanceof TooDeep) return null;
    throw e;
  }
}

/**
 * Server extraction with Readability. A JSON-LD Recipe on the page is put first as a clean list of
 * ingredients and steps. Null when there is no article text (fewer than MIN_PAGE_WORDS words).
 */
export function fromPage(html: string, url: string): Article | null {
  let recipe: Element | null = null;
  let recipeBy: string | null = null;
  try {
    const ld = ldParse(jsonLdBlocks(html));
    recipe = recipeBlock(ld);
    recipeBy = recipe ? recipeAuthor(ld) : null;
  } catch {
    // A recipe that cannot be read is left out; the article is still read.
    recipe = null;
  }
  const doc = parseDocument(parseable(html));
  const base = baseUrl(doc, url);
  const meta = metaByline(doc);
  type Parsed = { content?: unknown; byline?: string | null };
  let parsed = null as Parsed | null;
  if (readable(doc)) {
    try {
      parsed = new Readability(doc as never, {
        serializer: (el: unknown) => el,
      }).parse() as Parsed | null;
    } catch {
      // A Readability crash is "no article text": the same page crashes it again.
      parsed = null;
    }
  }
  const content = parsed?.content as DomNode | undefined;
  let children: Child[];
  try {
    children = content ? sanitizeChildren(content, base) : [];
  } catch (e) {
    if (e instanceof TooDeep) return null;
    throw e;
  }
  if (recipe) children = [recipe, ...children];
  return article(
    children,
    cleanByline(parsed?.byline) ?? meta ?? recipeBy,
    MIN_PAGE_WORDS,
  );
}

// -- recipes ------------------------------------------------------------------------------------

export type Json = Record<string, unknown>;

/** The objects of a page's JSON-LD blocks, @graph members included; a block that is not JSON is skipped. */
export function ldParse(blocks: string[]): Json[] {
  const objects: Json[] = [];
  for (const block of blocks) {
    try {
      ldObjects(JSON.parse(block), objects);
    } catch {
      // Not JSON: skipped, as a browser's structured-data reader skips it.
    }
  }
  return objects;
}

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

interface StepGroup {
  name: string | null;
  steps: string[];
}

/** A character reference: `&amp;`, `&frac12;`, `&#189;`, `&#xBD;` (the `;` may be missing). */
const CHAR_REF =
  /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g;
/** Distinct character references decoded per recipe; the rest stay as they are. */
const CHAR_REFS_MAX = 512;

/**
 * JSON-LD text may hold markup and character references: tags become spaces, and references are
 * decoded by the HTML parser, once for each distinct one (linkedom makes a text node of every
 * reference, so parsing the lines themselves can take seconds and hundreds of MB).
 */
function plainTexts(raw: string[]): string[] {
  if (!raw.length) return [];
  const lines = raw.map((s) =>
    s.slice(0, RECIPE_LINE_MAX * 4).replace(/<[^<>]*>/g, " ")
  );
  const refs = new Set<string>();
  for (const line of lines) {
    for (const m of line.matchAll(CHAR_REF)) {
      if (refs.size >= CHAR_REFS_MAX) break;
      refs.add(m[0]);
    }
  }
  const decoded = new Map<string, string>();
  if (refs.size) {
    const list = [...refs];
    const doc = parseDocument(
      `<!doctype html><html><body>${
        list.map((r) => `<p>${r}</p>`).join("")
      }</body></html>`,
    );
    Array.from(doc.querySelectorAll("body > p")).forEach((p, i) => {
      if (p.textContent !== list[i]) decoded.set(list[i], p.textContent ?? "");
    });
  }
  return lines.map((line) =>
    line.replace(CHAR_REF, (r) => decoded.get(r) ?? r).replace(/\s+/g, " ")
      .trim().slice(0, RECIPE_LINE_MAX)
  );
}

/** A JSON-LD value's text: a string, a number, or an object's `text` or `name`, a few levels deep. */
const textOf = (v: unknown, depth = 0): string | null =>
  typeof v === "string"
    ? v
    : typeof v === "number"
    ? String(v)
    : v && typeof v === "object" && depth < 3
    ? textOf((v as Json).text ?? (v as Json).name, depth + 1)
    : null;

/** recipeInstructions as groups of steps: a string, steps, HowToSections, or an ItemList. */
function stepGroups(value: unknown): { name: unknown; steps: string[] }[] {
  const groups: { name: unknown; steps: string[] }[] = [];
  let loose: string[] = [];
  const flush = () => {
    if (loose.length) groups.push({ name: null, steps: loose });
    loose = [];
  };
  const flat = (v: unknown, into: string[], depth = 0) => {
    if (depth > 3 || into.length >= RECIPE_MAX_LINES) return;
    if (typeof v === "string") {
      // One string can hold every step, one per line or paragraph.
      into.push(
        ...v.split(/\r?\n|<br\s*\/?>|<\/p>|<\/li>/i).filter((s) => s.trim()),
      );
    } else if (Array.isArray(v)) {
      for (const x of v) flat(x, into, depth + 1);
    } else if (v && typeof v === "object") {
      const o = v as Json;
      if (o.itemListElement) flat(o.itemListElement, into, depth + 1);
      else {
        const t = textOf(o);
        if (t) into.push(t);
      }
    }
  };
  const list = Array.isArray(value) ? value : [value];
  for (const x of list) {
    if (
      x && typeof x === "object" && !Array.isArray(x) &&
      (ldTypes(x as Json).includes("howtosection") ||
        ((x as Json).itemListElement && (x as Json).name))
    ) {
      flush();
      const steps: string[] = [];
      flat((x as Json).itemListElement, steps);
      groups.push({ name: (x as Json).name, steps });
    } else flat(x, loose);
  }
  flush();
  return groups;
}

const el = (tag: string, children: Child[]): Element => ({
  tag,
  attrs: [],
  children,
});

/**
 * A recipe's ingredients and steps from the page's JSON-LD, as a `section`, so a recipe reads
 * without the page around it; null when the page has no Recipe with either.
 */
export function recipeBlock(objects: Json[]): Element | null {
  const recipe = objects.find((o) => ldTypes(o).includes("recipe"));
  if (!recipe) return null;
  const rawIngredients = recipe.recipeIngredient ?? recipe.ingredients;
  const ingredients =
    (Array.isArray(rawIngredients) ? rawIngredients : [rawIngredients])
      .map((v) => textOf(v)).filter((s): s is string => !!s && !!s.trim())
      .slice(0, RECIPE_MAX_LINES);
  const groups = stepGroups(recipe.recipeInstructions);
  // One parse decodes every line.
  const names = groups.map((g) => textOf(g.name) ?? "");
  const lines = plainTexts([
    ...ingredients,
    ...names,
    ...groups.flatMap((g) => g.steps),
  ]);
  const ing = lines.splice(0, ingredients.length).filter(Boolean);
  const groupNames = lines.splice(0, names.length);
  let budget = RECIPE_MAX_LINES;
  const stepGroupsOut: StepGroup[] = groups.map((g, i) => {
    const steps = lines.splice(0, g.steps.length).filter(Boolean).slice(
      0,
      Math.max(budget, 0),
    );
    budget -= steps.length;
    return { name: groupNames[i] || null, steps };
  }).filter((g) => g.steps.length);
  if (!ing.length && !stepGroupsOut.length) return null;
  const children: Child[] = [];
  if (ing.length) {
    children.push(
      el("h2", ["Ingredients"]),
      el("ul", ing.map((s) => el("li", [s]))),
    );
  }
  if (stepGroupsOut.length) {
    children.push(el("h2", ["Steps"]));
    for (const g of stepGroupsOut) {
      if (g.name) children.push(el("h3", [g.name]));
      children.push(el("ol", g.steps.map((s) => el("li", [s]))));
    }
  }
  return el("section", children);
}

/** The Recipe's author (a name, a Person or a list of them), for a page without a byline. */
function recipeAuthor(objects: Json[]): string | null {
  const recipe = objects.find((o) => ldTypes(o).includes("recipe"));
  const raw = recipe?.author;
  const first = Array.isArray(raw) ? raw[0] : raw;
  const name = typeof first === "string"
    ? first
    : first && typeof first === "object"
    ? (first as Json).name
    : null;
  return typeof name === "string" && !/^https?:\/\//i.test(name.trim())
    ? cleanByline(name)
    : null;
}

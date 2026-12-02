// assistant-title (WP-10.38, ADR-0019): names saved images, snips, products and auction lots, and
// (WP-10.44) web pages, by their own name with a one-line summary, and (WP-10.47) notes: a name for
// an untitled note, up to three tags, a suggested collection and the note tidied.
// pg_cron (app_private.ai_titles_tick, migration 0033) POSTs {} through pg_net with the shared
// secret when a title job is waiting. The function claims title jobs with job_claim, sends each
// item's thumbnail (or a small original) and text to the model (WP-10.45: deepseek/deepseek-v4.1-flash
// through OpenRouter when OPENROUTER_API_KEY is set, else claude-haiku-5-5) with a JSON schema, and
// answers each job through ai_title_complete or ai_title_fail. The result is a suggestion stored in
// item_attributes.ai_*, apart from items.title, which is never changed (TEST-22).
//
// One model call per attempt (a 400 with a picture is tried once more without it). Overload, rate
// limits, server errors and network errors fail the job as retryable, so job_fail's backoff
// (1 min, 5 min, 30 min, 2 h, 12 h; five attempts) spaces the retries. An answer that fails the
// checks is retried once (two attempts, H16); an empty name is retried once when there was a
// picture or telling text (H14); an item with neither is never sent (H15), unless its picture
// failed to download (image_unavailable, retried with backoff and never paid for). The daily cap and the
// monthly budget are enforced at claim time (job_claim defers the job). Logs hold counts only.
//
// The answer is checked against the item's own text before it is kept (the AI-title evaluation of
// 2026-11-13, fixes H1-H16): facts the text does not state are dropped, a clean current title is
// kept, and web titles lose site labels. Each call logs its latency, host, prompt version and
// whether the picture was sent (assistant_calls, 0042).

import { costUsd } from "../_shared/assistant/budget.ts";
import { type Claude, MODELS, textOf } from "../_shared/assistant/claude.ts";
import { ClaudeError } from "../_shared/assistant/claude_http.ts";
import schema from "./schema.json" with { type: "json" };
import {
  contentWords,
  type NoteCollection,
  PIN_ON,
  PROMPT_VERSION,
  sameWord,
  stem,
  SYSTEM,
  titlesDisagree,
  userText,
  WEB_TYPES,
  withoutViewer,
} from "./prompt.ts";
import type { CallMeta, Failure, Store, TitleJob, Usage } from "./store.ts";

export const SECRET_HEADER = "x-ai-titles-secret";
/** Jobs per claim, claims per request, model calls at once, and the time after which no new claim starts. */
export const MAX_JOBS = 6;
export const MAX_ROUNDS = 3;
export const CONCURRENCY = 3;
export const BUDGET_MS = 45_000;
/** The claim's lease: a crashed run's jobs come back after this. */
export const VT_SECONDS = 180;
/** Largest picture sent (the claim offers a thumbnail first, else an original of at most 4 MiB). */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** R1: the same input gets the same answer, with fewer inventions. Not sent to Claude models. */
export const TEMPERATURE = 0.2;
/** H16: an answer that fails the checks is asked for at most this many times. */
export const MAX_INVALID_ATTEMPTS = 2;
/** item_attributes.ai_title is 1 to 80 characters (0033). */
export const TITLE_MAX = 80;
/** A web page's own name longer than this is not a name; up to it, a long headline is cut (H9). */
const WEB_TITLE_IN = 300;
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export interface Deps {
  secret: string;
  store: Store;
  /** Null when neither OPENROUTER_API_KEY nor ANTHROPIC_API_KEY is set: the function claims nothing. */
  claude: Claude | null;
  /** The model asked (WP-10.45: an OpenRouter model when OPENROUTER_API_KEY is set); default MODELS.tag. */
  model?: string;
  now?: () => number;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

async function secretMatches(given: string, expected: string) {
  const digest = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// A content-hash or id file name (web/src/core/text.ts isMachineName, ADR-0018 §8), or a camera's or a
// site's numbered picture ("40280854.jpeg", "IMG_2041.HEIC"); the same as app_private.ai_title_machine_name.
const MACHINE =
  /^(?:(?:sha(?:1|256|512)[-_])?(?:[0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]{1,5})?|(?:img|dsc|dscn|pxl|photo|image)?[_-]?\d{4,}(?:[_-]\d+)*\.(?:jpe?g|png|gif|webp|heic|heif|avif))$/i;
const SMALL = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function titleWord(word: string, first: boolean): string {
  return word.split("-").map((part, i) => {
    if (!part) return part;
    // Keep words that already carry capitals past the first letter: iPhone, LED, McCoy.
    if (/\p{Lu}/u.test(part.slice(1))) return part;
    const lower = part.toLowerCase();
    if (!first && i === 0 && SMALL.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join("-");
}

/** Three or more words, all their letters capitals: a shop's styling, not an acronym (H8d). */
export function allCaps(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  const wordsWithLetters = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return wordsWithLetters.length >= 3 && letters.length >= 6 &&
    letters.every((l) => l !== l.toLowerCase() && l === l.toUpperCase());
}

const QUOTES = `"'“”‘’`;
const CLOSES: Record<string, string> = {
  '"': '"',
  "'": "'",
  "“": "”",
  "‘": "’",
  "”": "”",
  "’": "’",
};

/**
 * Quotes around the whole text are dropped (H9), and a lone opening or closing quote; a quote after
 * a digit is an inch or foot mark (9", 5') and stays.
 */
function unquote(text: string): string {
  const has = (s: string) => [...s].some((c) => QUOTES.includes(c));
  if (text.length > 2 && CLOSES[text[0]] === text[text.length - 1]) {
    const inner = text.slice(1, -1);
    if (!has(inner) || !/\d$/.test(inner)) return inner.trim();
  }
  let t = text;
  if (QUOTES.includes(t[0] ?? "") && !has(t.slice(1))) t = t.slice(1);
  const last = t[t.length - 1] ?? "";
  if (
    QUOTES.includes(last) && !has(t.slice(0, -1)) && !/\d$/.test(t.slice(0, -1))
  ) {
    t = t.slice(0, -1);
  }
  return t.trim();
}

/**
 * The first `n` UTF-16 units of the text, never half of a surrogate pair: an emoji cut in two is
 * not valid Unicode, and Postgres refuses the JSON that carries it.
 */
function sliceUnits(text: string, n: number): string {
  return text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
}

/** The text cut at a word boundary to at most `max` characters, "…" included. */
function cutWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = sliceUnits(text, max);
  const space = cut.lastIndexOf(" ");
  const base = space > max / 2 ? cut.slice(0, space) : sliceUnits(cut, max - 1);
  return base.replace(/[\s,;:.|·–—-]+$/u, "") + "…";
}

/**
 * The model's title, tidied, or null when it is empty, too long or a machine name. A web page's
 * name keeps its own case (react-window, macOS) and a closing "!" or "?" (Yahoo!), and a long
 * headline is cut at a word (H9); anything else is put in Title Case (an all-capitals title is
 * lowered first).
 */
export function cleanTitle(raw: unknown, ownCase = false): string | null {
  return titleCheck(raw, ownCase, true).title;
}

type TitleCheck = { title: string; reason?: never } | {
  title: null;
  reason: InvalidReason;
};

/**
 * `cut` false leaves a long web name whole (up to WEB_TITLE_IN) for webTitle, which cuts it only
 * after the site's labels are off: a headline that fits without its label keeps every word.
 */
function titleCheck(raw: unknown, ownCase: boolean, cut: boolean): TitleCheck {
  if (typeof raw !== "string") return { title: null, reason: "schema" };
  let text = unquote(raw.replace(/\s+/g, " ").trim())
    .replace(ownCase ? /[.,;:]+$/ : /[.,;:!]+$/, "")
    .trim();
  if (!text) return { title: null, reason: "title_empty_after_clean" };
  if (MACHINE.test(text)) return { title: null, reason: "machine_name" };
  if (text.length > TITLE_MAX) {
    if (!ownCase || text.length > WEB_TITLE_IN) {
      return { title: null, reason: "title_too_long" };
    }
    if (cut) text = cutWords(text, TITLE_MAX);
  }
  if (ownCase) return { title: text };
  if (allCaps(text)) text = text.toLowerCase();
  return {
    title: text.split(" ").map((w, i) => titleWord(w, i === 0)).join(" "),
  };
}

/** A web page's summary: one sentence of at most 160 characters, or null. */
function summaryOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // H10: a quote the model escaped twice (a 9\" head).
  const all = raw.replace(/\\(?=["'])/g, "").replace(/\s+/g, " ").trim();
  // One sentence: anything after it is the model talking to itself ("Hmm, that's too similar").
  // A lone capital before the stop is an initial ("by L.N. Fowler"), not a sentence's end.
  const first = /^(.{12,}?(?<!(?:^|[\s.])\p{Lu})[.!?])\s+\p{Lu}/u.exec(all);
  const text = first ? first[1] : all;
  if (!text || MACHINE.test(text)) return null;
  if (text.length <= 160) return text;
  const cut = sliceUnits(text, 159);
  return cut.slice(0, cut.lastIndexOf(" ") > 80 ? cut.lastIndexOf(" ") : 159)
    .trim() + "…";
}

/** A fact as text: trimmed, at most `max` characters, cut at a word with "…" (H5). */
function clip(x: unknown, max = 60): string | null {
  if (typeof x !== "string") return null;
  const t = x.replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length <= max) return t;
  const head = sliceUnits(t, max - 2);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : sliceUnits(head, max - 3))
    .replace(/[\s,;:.|·–—-]+$/u, "") + "…";
}

const list = (x: unknown, max: number, lower: boolean) =>
  Array.isArray(x)
    ? [
      ...new Set(
        x.map((v) => clip(v)).filter((v): v is string => v !== null).map((
          v,
        ) => lower ? v.toLowerCase() : v),
      ),
    ].slice(0, max)
    : [];

// -- the item's own text (H1-H8, H13-H15) ------------------------------------------------------

/** What the item says about itself: the answer's facts and names are checked against it. */
export interface Source {
  title?: string | null;
  source_title?: string | null;
  source_url?: string | null;
  source_domain?: string | null;
  source_site_name?: string | null;
  source_description?: string | null;
  /** The person's note on a thing (for a note, its text is the note itself). */
  note?: string | null;
  product?: Record<string, string> | null;
  /** Pinterest's board (I3). */
  board?: string | null;
  /** Whether the model saw a picture. */
  picture?: boolean;
}

/** Lower case, letters and digits only: "B & H Auction" is "bhauction". */
const norm = (s: string | null | undefined) =>
  (s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A domain's own name: latticework-x for latticework-x.com, pinimg for i.pinimg.com. */
export function domainStem(domain: string | null | undefined): string {
  const labels = (domain ?? "").toLowerCase().replace(/^www\./, "").split(".")
    .filter(Boolean);
  if (labels.length < 2) return labels[0] ?? "";
  const n = labels.length;
  const secondLevel = n >= 3 && labels[n - 1].length === 2 &&
    ["co", "com", "org", "net", "ac", "gov", "or", "ne"].includes(
      labels[n - 2],
    );
  return labels[secondLevel ? n - 3 : n - 2];
}

/** The site, shop and domain names, normalized. */
function siteNames(src: Source): Set<string> {
  return new Set(
    [
      src.source_site_name,
      src.product?.shop,
      src.source_domain,
      domainStem(src.source_domain),
    ].map(norm).filter((s) => s.length >= 2),
  );
}

/** All the text the item came with, for checking facts against. */
function sourceText(src: Source): string {
  return [
    src.title,
    src.source_title,
    src.source_description,
    src.note,
    src.board,
    ...Object.values(src.product ?? {}),
  ].filter((s): s is string => typeof s === "string" && !!s.trim()).join(
    " \n ",
  );
}

const PLACEHOLDER = new Set([
  "untitled",
  "image",
  "images",
  "photo",
  "photos",
  "picture",
  "pictures",
  "pic",
  "screenshot",
  "screen",
  "shot",
  "snip",
  "img",
  "file",
  "download",
  "downloads",
  "new",
  "item",
  "page",
  "home",
  "no",
  "subject",
  "saved",
  // H7: a page's own labels, not a thing's name ("Sold Out", "New Arrivals", "Product Details").
  "sold",
  "out",
  "arrival",
  "arrivals",
  "detail",
  "details",
  "product",
  "products",
  "overview",
  "collection",
  "collections",
  "view",
  "all",
]);

/** A title that says nothing about the thing: empty, a file name, a site name, a board label. */
function boilerplate(t: string | null | undefined, src: Source): boolean {
  const s = (t ?? "").trim();
  if (!s) return true;
  if (MACHINE.test(s) || PIN_ON.test(s)) return true;
  if (siteNames(src).has(norm(s))) return true;
  if (/^\(no subject\)/i.test(s)) return true;
  const ws = s.toLowerCase().match(/\p{L}+/gu) ?? [];
  return !ws.length || ws.every((w) => PLACEHOLDER.has(w));
}

/** Text that says what the thing is: a real title, a note or a description (H14, H15). */
export function usableText(src: Source): boolean {
  return !boilerplate(src.title, src) || !boilerplate(src.source_title, src) ||
    !!src.note?.trim() || !!src.source_description?.trim();
}

const SALE_WORDS = new Set([
  "lot",
  "lots",
  "auction",
  "auctions",
  "buy",
  "shop",
  "sale",
  "pin",
  "pinterest",
  "amazon",
  "etsy",
  "ebay",
  "marketplace",
  "facebook",
  "gallery",
]);

/**
 * The current title when it is already a clean name for the thing (H7): one to five words, at
 * most 40 characters, no digits, separators, quotes or sale and site words, not a site, file or
 * placeholder name. In Title Case, its words unchanged.
 */
export function cleanCurrentTitle(src: Source): string | null {
  const t = (src.title ?? "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 40) return null;
  const ws = t.split(" ");
  if (ws.length > 5) return null;
  if (/[\d|#"()×]/.test(t) || /\bw\//i.test(t)) return null;
  if (/\.[a-z0-9]{2,5}$/i.test(t)) return null;
  if (
    ws.some((w) => SALE_WORDS.has(w.toLowerCase().replace(/[^\p{L}]/gu, "")))
  ) {
    return null;
  }
  if (boilerplate(t, src)) return null;
  if (isColour(t)) return null; // "Black": a variant, not a name
  return cleanTitle(t);
}

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  pair: 2,
  pairs: 2,
};
const COUNT_CUE =
  /\b(?:set|lot|pack|box|pair)\s+of\b|\bpairs?\b|\b\d+\s*-?\s*(?:pc|pcs|piece|pieces|pack|count|ct)\b|\(\d+\)/i;

/** H1: the text states a quantity of separate things, and this number. */
function statedCount(n: number, text: string): boolean {
  if (!COUNT_CUE.test(text)) return false;
  if (new RegExp(`(?<![\\d.,])${n}(?!\\d|[.,]\\d)`).test(text)) return true;
  return (text.toLowerCase().match(/\p{L}+/gu) ?? []).some((w) =>
    NUMBER_WORDS[w] === n
  );
}

const numbersIn = (s: string) =>
  (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => Number(x.replace(",", ".")));

/** H2: a size as the text states it; never a picture's pixel size or shape. */
function statedDimensions(d: string, text: string): boolean {
  if (/pixel|px\b|aspect|ratio|orientation/i.test(d)) return false;
  const stated = new Set(numbersIn(text));
  return numbersIn(d).every((n) => stated.has(n));
}

const COLOURS = new Set([
  "black",
  "white",
  "grey",
  "gray",
  "gold",
  "golden",
  "silver",
  "brown",
  "green",
  "blue",
  "red",
  "teal",
  "pink",
  "beige",
  "ivory",
  "cream",
  "olive",
  "terracotta",
  "mint",
  "yellow",
  "orange",
  "purple",
  "violet",
  "navy",
  "tan",
  "taupe",
  "burgundy",
  "maroon",
  "turquoise",
  "charcoal",
  "khaki",
  "mustard",
  "rust",
  "sage",
  "coral",
  "aqua",
  "lavender",
  "multicolor",
  "multicolour",
  "light",
  "dark",
  "pale",
  "deep",
  "bright",
  "off",
  "and",
]);

/** H3: a material entry that is only colour words ("black", "light blue"). */
const isColour = (m: string) => {
  const ws = m.toLowerCase().match(/\p{L}+/gu) ?? [];
  return ws.length > 0 && ws.every((w) => COLOURS.has(w)) &&
    ws.some((w) =>
      !["light", "dark", "pale", "deep", "bright", "off", "and"]
        .includes(w)
    );
};

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * H3: "gold" or "silver" is the metal, not a colour, when the name says it ("Silver Teapot") or the
 * text says solid, sterling, karat or plated; otherwise it is a finish ("Gold" brass lamp).
 */
function metalStated(m: string, title: string, text: string | null): boolean {
  if (m !== "gold" && m !== "silver") return false;
  return new RegExp(`\\b${m}\\b`, "i").test(title) ||
    /\bsterling\b|\bsolid (?:gold|silver)\b|\b\d{1,2} ?(?:k|kt|karat|carat)\b|\bkarat\b|plated|silver ?plate/i
      .test(text ?? "");
}

/** H3: materials that are also the name of a thing ("Wine Glass" is glass): kept as a material. */
const MATERIAL_WORDS = new Set([
  "glass",
  "crystal",
  "wood",
  "oak",
  "walnut",
  "teak",
  "pine",
  "brass",
  "bronze",
  "copper",
  "iron",
  "steel",
  "silver",
  "gold",
  "pewter",
  "tin",
  "marble",
  "stone",
  "concrete",
  "ceramic",
  "porcelain",
  "clay",
  "terracotta",
  "leather",
  "wool",
  "cotton",
  "linen",
  "silk",
  "velvet",
  "jute",
  "rattan",
  "wicker",
  "bamboo",
  "cane",
  "paper",
  "enamel",
  "resin",
  "acrylic",
]);

/** H4: words that make a "brand" a shop, a site or a style. */
const NOT_BRAND =
  /auction|marketplace|shipped and sold|\bstore\b|\.com\b|pinimg|\bstyle\b|inspired/i;
/**
 * H4: marketplaces and sites that sell or show other makers' things, normalized. A first-party
 * shop's own name is its maker (CB2 on cb2.com, an Amazon brand store), so the shop is not checked.
 */
const MARKETPLACE =
  /^(?:pinterest|amazon|etsy|ebay|aliexpress|walmart|hibid|facebook|google|instagram)$/;
/** H4/H6: a style or period, not a maker ("Danish Modern"). */
const STYLE =
  /^(?:danish modern|mid-?century(?: modern)?|art deco|art nouveau|victorian|edwardian|boho|bohemian|farmhouse|modern|contemporary|vintage|antique|retro|rustic|industrial|scandinavian|minimalist)$/i;

/** H6: words a thing's name never carries. */
const NAME_NOISE = new Set(["framed", "signed", "lot", "auction", "listing"]);

/** H6: drop a leading brand and the noise words; null when nothing would remain. */
function thingName(title: string, brand: string | null): string {
  let ws = title.split(" ");
  if (brand) {
    const b = brand.split(/\s+/).map(norm);
    const head = ws.slice(0, b.length).map(norm);
    if (
      ws.length - b.length >= 2 && head.length === b.length &&
      head.every((w, i) => w === b[i])
    ) {
      ws = ws.slice(b.length);
    }
  }
  const kept = ws.filter((w) => !NAME_NOISE.has(norm(w)));
  while (kept.length && SMALL.has(kept[0].toLowerCase())) kept.shift();
  while (kept.length && SMALL.has(kept[kept.length - 1].toLowerCase())) {
    kept.pop();
  }
  if (!kept.length) return title;
  return kept.map((w, i) => i === 0 ? titleWord(w, true) : w).join(" ");
}

// -- web titles (H8) ----------------------------------------------------------------------------

const SEPARATOR = /( (?:-|\||—|–|·) |: )/;

/** Words that follow a site's name in its own label: a country, "Official Site", "Online Store". */
const LABEL_TAIL = new Set([
  "united",
  "states",
  "of",
  "america",
  "usa",
  "us",
  "uk",
  "kingdom",
  "canada",
  "australia",
  "eu",
  "europe",
  "international",
  "global",
  "official",
  "site",
  "website",
  "online",
  "store",
  "shop",
  "home",
  "page",
  "the",
]);

function urlPath(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function isHomepage(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (u.pathname === "/" || u.pathname === "") && !u.search;
  } catch {
    return false;
  }
}

/** A Pinterest board as a name: no trailing punctuation, in Title Case ("References for Drawing"). */
function pinBoard(board: string): string {
  const b = board.replace(/[\s!?.,;:…]+$/u, "").trim() || board.trim();
  return b.split(/\s+/).map((w, i) => titleWord(w, i === 0)).join(" ");
}

/**
 * A web page's name with the site's label taken off (H8): "Color - Claude Code" is "Color"; a
 * homepage keeps the part that names the site ("Mural"); a repository drops its owner; "Pin on
 * Furniture" is "Furniture Pin"; an all-capitals name is put in Title Case, and words whose case
 * the model changed get the page's case back.
 */
export function webTitle(title: string, src: Source): string {
  let t = title.trim();
  const pin = PIN_ON.exec(t);
  // Not finishWeb: the page's case would undo the board's Title Case ("references for drawing").
  if (pin) return cutWords(`${pinBoard(pin[1])} Pin`, TITLE_MAX);
  if (/(?:^|\.)github\.com$/i.test(src.source_domain ?? "")) {
    const repo = /^[\w.-]+\/([\w.-]+)(.*)$/.exec(t);
    if (repo) t = (repo[1] + repo[2]).trim();
  }
  const stemN = norm(domainStem(src.source_domain));
  const site = norm(src.source_site_name);
  const labels = [site, stemN].filter((s) => s.length >= 3);
  const path = norm(urlPath(src.source_url));
  // H8a: the site's name alone, or followed by locale or shop words ("Zara Home United States of
  // America"), by one word ("Claude Code") or by words of the page's own address. Real title
  // text that starts with the name ("Apple Watch Compatibility", "Artists We Love") stays.
  const isLabel = (seg: string) => {
    const n = norm(seg);
    if (!n) return false;
    if (labels.includes(n)) return true;
    const ws = seg.trim().split(/\s+/).filter((w) => norm(w));
    let acc = "";
    for (let i = 0; i < ws.length - 1; i++) {
      acc += norm(ws[i]);
      if (!labels.some((s) => s.startsWith(acc))) return false;
      if (!labels.includes(acc)) continue;
      const rest = ws.slice(i + 1).map(norm);
      if (
        rest.length === 1 || rest.every((w) => LABEL_TAIL.has(w)) ||
        rest.every((w) => w.length >= 3 && path.includes(w))
      ) {
        return true;
      }
    }
    return false;
  };
  const namesSite = (seg: string) => {
    const n = norm(seg);
    return n.length >= 3 && labels.some((s) => n.includes(s) || s.includes(n));
  };
  const home = isHomepage(src.source_url);
  const parts = t.split(SEPARATOR);
  if (parts.length > 1) {
    const segments = parts.filter((_, i) => i % 2 === 0);
    if (home) {
      const named = segments.find(namesSite);
      if (named) return finishWeb(named.trim(), src);
    }
    // Trailing site labels, then a leading one equal to the site's name.
    while (parts.length > 2 && isLabel(parts[parts.length - 1])) {
      parts.splice(parts.length - 2, 2);
    }
    if (parts.length > 2 && labels.includes(norm(parts[0]))) {
      parts.splice(0, 2);
    }
    t = parts.join("").trim();
  }
  if (home && !namesSite(t)) {
    // The model kept the headline: the page title may still name the site.
    const page = src.source_title ?? src.title ?? "";
    const named = page.split(SEPARATOR).filter((_, i) => i % 2 === 0).find(
      namesSite,
    );
    if (named) t = named.trim();
  }
  return finishWeb(t, src);
}

function finishWeb(t: string, src: Source): string {
  const page = src.source_title ?? src.title ?? "";
  if (page && !allCaps(page)) {
    // H8e: the page's case for words the model only re-cased ("Relighting of Photographs").
    const theirs = new Map<string, string>();
    for (const w of page.split(/\s+/)) {
      const k = w.toLowerCase();
      if (!theirs.has(k)) theirs.set(k, w);
    }
    t = t.split(" ").map((w) => theirs.get(w.toLowerCase()) ?? w).join(" ");
  }
  if (allCaps(t)) {
    t = t.toLowerCase().split(" ").map((w, i) => titleWord(w, i === 0)).join(
      " ",
    );
  }
  return cutWords(t, TITLE_MAX);
}

// -- notes (WP-10.47) ---------------------------------------------------------------------------

/** The longest note the claim hands over whole (job_inputs, 0036); a longer one is not tidied. */
export const NOTE_MAX = 4000;
/** Only a quick note is tidied: its tidy is stored in ai_facts, whose check is 4096 bytes (0033). */
export const NOTE_FORMAT_MAX = 1500;
/** The tidy's own budget in ai_facts, in UTF-8 bytes, leaving room for tags and the collection. */
const FORMAT_MAX_BYTES = 3000;
/** Room for a note's answer, which repeats the note as its tidy. */
export const NOTE_MAX_TOKENS = 3000;

const words = (s: string) =>
  s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) ??
    [];

/** H12: shorthand a tidy may spell out. */
const SHORTHAND: Record<string, string> = {
  ppl: "people",
  u: "you",
  ur: "your",
  w: "with",
  bc: "because",
  thx: "thanks",
  pls: "please",
  b4: "before",
};

/** At most `max` edits apart, a swap of two letters counting as one (a fixed typo: teh, holywood). */
function near(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let before: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
      ) {
        cur[j] = Math.min(cur[j], (before[j - 2] ?? Infinity) + 1);
      }
      best = Math.min(best, cur[j]);
    }
    if (best > max) return false;
    before = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/** Typo room for a word: one edit from three letters, two from five ("teh", "dont", "holywood"). */
const slack = (w: string) => w.length >= 5 ? 2 : w.length >= 3 ? 1 : 0;

/** Share of `from`'s words found in `to`, a typo apart at most. */
function kept(from: string[], to: string[]): number {
  if (!from.length) return 1;
  const pool = new Set(to);
  const found = from.filter((w) =>
    pool.has(w) ||
    (slack(w) > 0 && to.some((x) => near(w, x, slack(w))))
  );
  return found.length / from.length;
}

const REFS = /!\[[^\]]*\]\([^)]+\)|\bhttps?:\/\/\S+|saver-asset:[\w-]+/g;
const CAPS_WORD = /(?<![\p{L}\p{N}])\p{Lu}{2,}(?![\p{L}\p{N}])/gu;

/**
 * The model's tidied note, or null when it is unsafe or pointless: the note was cut short, nothing
 * changed but spaces, an image, link or asset went missing, a tenth of the words were dropped (one
 * word in a note under ten, H12), more than a few were added, or a word in capitals was lowered.
 * The note's own words are the person's; tidying never rewrites them. Shorthand (ppl, w/, u) may
 * be spelled out.
 */
export function safeFormat(
  note: string,
  raw: unknown,
  noteLength = note.length,
): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (noteLength > NOTE_FORMAT_MAX || note.length < noteLength) return null;
  const out = raw.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
  if (new TextEncoder().encode(out).length > FORMAT_MAX_BYTES) return null;
  if (out.replace(/\s+/g, " ") === note.trim().replace(/\s+/g, " ")) {
    return null;
  }
  const refs = note.match(REFS) ?? [];
  if (refs.some((r) => !out.includes(r))) return null;
  const caps = new Set(out.replace(REFS, " ").match(CAPS_WORD) ?? []);
  const lowered = out.toLowerCase();
  for (const w of note.replace(REFS, " ").match(CAPS_WORD) ?? []) {
    if (!caps.has(w) && lowered.includes(w.toLowerCase())) return null;
  }
  const a = words(note.replace(REFS, " ")).map((w) => SHORTHAND[w] ?? w);
  const b = words(out.replace(REFS, " "));
  const share = kept(a, b);
  const missing = a.length - Math.round(share * a.length);
  if (share < 0.9 && !(a.length < 10 && missing <= 1)) return null;
  const added = b.length - Math.round(kept(b, a) * b.length);
  if (added > Math.max(3, Math.ceil(a.length * 0.15))) return null;
  return out;
}

/** H11: tags that name the kind of item, not its subject. */
const TAG_STOP = new Set([
  "note",
  "notes",
  "idea",
  "ideas",
  "text",
  "thought",
  "thoughts",
  "misc",
  "stuff",
  "todo",
  "random",
]);

/** What an answer is checked against: the item's text, and for a note the person's tags and collections. */
export interface NoteContext {
  title?: string | null;
  /** The person's own tags: a tag the model reuses keeps their spelling. */
  tags?: string[] | null;
  note?: string | null;
  noteLength?: number | null;
  collections?: NoteCollection[] | null;
  /** The collections the note is already in (I5): never suggested again (H11). */
  memberOf?: string[] | null;
  /** The item's own text (H1-H8, H13); without it, the answer is checked on its own. */
  source?: Source | null;
}

export interface Result {
  title: string;
  facts: Record<string, unknown> | null;
  /** Notes only: new topic tags, lower case, at most three. */
  tags?: string[];
}

/** Why an answer is not used (H16, logged as assistant_calls.reason). */
export type InvalidReason =
  | "json_parse"
  | "schema"
  | "title_empty_after_clean"
  | "title_too_long"
  | "machine_name";

/** An answer kept, or why not: invalid output, or a name the item's text does not support (H13). */
export type Judgement =
  | { result: Result }
  | { invalid: InvalidReason }
  | { unsupported: true };

/**
 * The answer checked against schema.json: {title, facts, tags} with empty facts dropped, or null.
 * A web page (type bookmark, link, article or video) keeps its name's case and its summary; any
 * other type drops the summary. A note (WP-10.47) keeps its own title when it has one, and gets
 * tags, a collection of the person's (facts.collection_id) and a safely tidied text
 * (facts.formatted); runJob adds facts.formatted_from.
 */
export function validResult(
  value: unknown,
  type = "image",
  ctx: NoteContext = {},
): Result | null {
  const j = judge(value, type, ctx);
  return "result" in j ? j.result : null;
}

/** validResult with the reason an answer is not used. */
export function judge(
  value: unknown,
  type = "image",
  ctx: NoteContext = {},
): Judgement {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { invalid: "schema" };
  }
  const v = value as Record<string, unknown>;
  const web = WEB_TYPES.has(type);
  const note = type === "note";
  const thing = !web && !note;
  const src = ctx.source ?? null;
  const own = note && typeof ctx.title === "string" && ctx.title.trim()
    ? ctx.title.trim()
    : null;
  const checked = own ? { title: own } : titleCheck(v.title, web, false);
  if (checked.title === null) return { invalid: checked.reason };
  let title: string = checked.title;
  const f = (v.facts && typeof v.facts === "object" ? v.facts : {}) as Record<
    string,
    unknown
  >;
  const text = src ? sourceText(src) : null;
  const facts: Record<string, unknown> = {};
  if (thing) {
    const dimensions = clip(f.dimensions);
    if (dimensions && (text === null || statedDimensions(dimensions, text))) {
      facts.dimensions = dimensions;
    }
    if (
      Number.isInteger(f.count) && (f.count as number) > 1 &&
      (text === null || statedCount(f.count as number, text))
    ) {
      facts.count = Math.min(f.count as number, 10_000);
    }
    const head = stem(title.split(" ").pop() ?? "");
    const colours: string[] = [];
    const materials = list(f.materials, 8, true).filter((m) => {
      if (isColour(m) && !metalStated(m, title, text)) {
        colours.push(sentence(m));
        return false;
      }
      return stem(m) !== head || MATERIAL_WORDS.has(stem(m));
    }).slice(0, 4);
    if (materials.length) facts.materials = materials;
    let brand = clip(f.brand);
    if (brand && src) {
      const b = norm(brand);
      if (
        !b || MARKETPLACE.test(b) || NOT_BRAND.test(brand) ||
        STYLE.test(brand) || !norm(text).includes(b)
      ) {
        brand = null;
      }
    }
    if (brand) facts.brand = brand;
    const noteN = norm(src?.note);
    const details = [
      ...list(f.details, 8, false).filter((d) =>
        !/^category:|\s>\s/i.test(d) && !(noteN && norm(d) === noteN)
      ),
      ...colours,
    ].filter((d) => d.toLowerCase() !== title.toLowerCase());
    const unique = [...new Map(details.map((d) => [d.toLowerCase(), d]))
      .values()].slice(0, 5);
    if (unique.length) facts.details = unique;
    if (src) {
      // H7: a clean current title is kept, its words as they are, unless the picture shows a
      // different thing than a title from another page.
      const keepOwn = (type === "product" || type === "auction" ||
        !src.picture) &&
        !(src.picture && titlesDisagree(src.title, src.source_title));
      let current = keepOwn ? cleanCurrentTitle(src) : null;
      const said = norm(clip(f.brand));
      if (current && said && norm(current) === said) current = null; // a bare brand
      if (
        current && src.picture && (type === "product" || type === "auction")
      ) {
        // With a picture, a product's current title must name the thing the model saw or the page
        // names: "Sold Out" or a variant label shares no word with either.
        const mine = contentWords(current);
        const seen = [
          ...contentWords(checked.title),
          ...contentWords(src.source_title),
        ];
        if (!mine.some((w) => seen.some((x) => sameWord(w, x)))) current = null;
      }
      if (current) {
        title = current;
      } else {
        title = thingName(title, brand);
        // H13: with no picture, the name must come from the text.
        if (!src.picture) {
          const theirs = contentWords(text);
          const mine = contentWords(title);
          if (
            mine.length && !mine.some((w) => theirs.some((x) => sameWord(w, x)))
          ) {
            return { unsupported: true };
          }
        }
      }
    }
  }
  if (web) title = src ? webTitle(title, src) : cutWords(title, TITLE_MAX);
  const summary = web ? summaryOf(f.summary) : null;
  if (summary && summary.toLowerCase() !== title.toLowerCase()) {
    facts.summary = summary;
  }
  let tags: string[] = [];
  if (note) {
    const theirs = new Map(
      (ctx.tags ?? []).map((t) => [t.toLowerCase().normalize("NFKC"), t]),
    );
    tags = list(
      Array.isArray(v.tags)
        ? v.tags.map((t) => typeof t === "string" ? t.replace(/^\s*#+/, "") : t)
        : [],
      6,
      true,
    ).filter((t) => {
      const last = t.split(/\s+/).pop() ?? "";
      return t.length <= 40 && !TAG_STOP.has(t) && !TAG_STOP.has(last);
    }).slice(0, 3).map((t) => theirs.get(t.normalize("NFKC")) ?? t);
    const id = typeof v.collection === "string" ? v.collection.trim() : "";
    if (
      id && (ctx.collections ?? []).some((c) => c.id === id) &&
      !(ctx.memberOf ?? []).includes(id)
    ) {
      facts.collection_id = id;
    }
    const formatted = safeFormat(
      ctx.note ?? "",
      v.formatted,
      ctx.noteLength ?? (ctx.note ?? "").length,
    );
    if (formatted) facts.formatted = formatted;
  }
  const out: Result = {
    title,
    facts: Object.keys(facts).length ? facts : null,
  };
  if (note) out.tags = tags;
  return { result: out };
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const retryableStatus = (s: number) =>
  s === 408 || s === 409 || s === 429 || s >= 500;

type Outcome = "done" | "queued" | "failed" | "error";

/**
 * A web page's own title when the model gave none (H14): never just the site's name, and never a
 * Pinterest board label ("Pin on Furniture" names the board, not the pin: P5's empty title stands).
 */
function webFallback(src: Source): string | null {
  for (const raw of [src.source_title, src.title]) {
    if (typeof raw === "string" && PIN_ON.test(raw.trim())) continue;
    const t = cleanTitle(raw, true);
    if (!t) continue;
    const named = webTitle(t, src);
    if (named && !siteNames(src).has(norm(named))) return named;
  }
  return null;
}

/** Attempts that wait for a picture that failed to download before the text is used alone. */
export const PICTURE_ATTEMPTS = 3;

async function runJob(
  job: TitleJob,
  claude: Claude,
  store: Store,
  model: string,
  now: () => number,
) {
  const item = job.inputs.item ?? {};
  const type = item.type ?? "image";
  const web = WEB_TYPES.has(type);
  const want = job.inputs.want;
  if (
    want &&
    (type === "note"
      ? !want.title && !want.tags && !want.collection && !want.formatted
      : want.title === false)
  ) {
    // Every part this job would write is switched off (0038): never pay for an answer that is thrown away.
    return await store.fail(job, { error: "feature_off", retryable: false });
  }
  let picture: unknown = null;
  let pictureLost = false;
  const image = job.inputs.image;
  if (image && IMAGE_TYPES.has(image.mime)) {
    const bytes = await store.download(image, MAX_IMAGE_BYTES).catch(() =>
      null
    );
    if (bytes && bytes.length) {
      picture = {
        type: "image",
        source: { type: "base64", media_type: image.mime, data: base64(bytes) },
      };
    } else if (image.bytes <= MAX_IMAGE_BYTES) {
      // A picture that should have come: missing, or Storage or the network failed for now.
      pictureLost = true;
    }
  }
  const src: Source = {
    title: withoutViewer(item.title),
    source_title: withoutViewer(item.source_title),
    source_url: item.source_url ?? null,
    source_domain: item.source_domain ?? null,
    source_site_name: item.source_site_name ?? null,
    source_description: item.source_description ?? null,
    note: type === "note" ? null : item.note ?? null,
    product: job.inputs.product ?? null,
    board: item.board ?? null,
    picture: !!picture,
  };
  if (
    !web && type !== "note" && pictureLost && job.attempts < PICTURE_ATTEMPTS
  ) {
    // A thing named without its picture is named from a caption, a folder or a board: wait for the
    // picture (job_fail's backoff; nothing was paid for), and only after that go on with the text.
    console.warn("assistant-title: picture not downloaded, retrying later");
    return await store.fail(job, {
      error: "image_unavailable",
      retryable: true,
    });
  }
  if (!web && type !== "note" && !picture && !usableText(src)) {
    if (pictureLost) {
      // The picture is all there is to name it by: try again later rather than give up (job_fail's
      // backoff and attempt limit apply; nothing was paid for).
      console.warn("assistant-title: picture not downloaded, retrying later");
      return await store.fail(job, {
        error: "image_unavailable",
        retryable: true,
      });
    }
    // H15: no picture and no text that says what it is: nothing to pay a model for.
    return await store.fail(job, {
      error: "nothing_to_name",
      retryable: false,
    });
  }
  const retryEmpty = job.inputs.previous_error === "empty_title";
  const text = (withPicture: boolean) => ({
    type: "text",
    text: userText({
      type,
      title: item.title ?? null,
      source_title: item.source_title ?? null,
      source_url: item.source_url ?? null,
      source_domain: item.source_domain ?? null,
      source_site_name: item.source_site_name ?? null,
      source_description: item.source_description ?? null,
      note: item.note ?? null,
      note_length: item.note_length ?? null,
      product: job.inputs.product ?? null,
      tags: job.inputs.tags ?? null,
      collections: job.inputs.collections ?? null,
      member_of: job.inputs.member_of ?? null,
      want: job.inputs.want ?? null,
      board: item.board ?? null,
      picture: withPicture,
      retry_empty: retryEmpty,
    }),
  });
  const ask = (withPicture: boolean) =>
    claude.create({
      model,
      max_tokens: type === "note" ? NOTE_MAX_TOKENS : 2000,
      ...(model.startsWith("claude-") ? {} : { temperature: TEMPERATURE }),
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{
        role: "user",
        content: withPicture && picture ? [picture, text(true)] : [text(false)],
      }],
    });

  const started = now();
  let sent = !!picture;
  let message;
  try {
    try {
      message = await ask(sent);
    } catch (e) {
      if (picture && e instanceof ClaudeError && e.status === 400) {
        // I6: the picture is dropped; the call log says so (picture_sent false).
        console.warn(
          "assistant-title: picture refused (400), asked without it",
        );
        sent = false;
        message = await ask(false);
      } else throw e;
    }
  } catch (e) {
    // An account out of credit answers 400 too, but the job is fine: wait for the account.
    const outOfCredit = e instanceof ClaudeError &&
      (e.status === 402 || /credit balance|insufficient credits/i.test(e.body));
    const failure: Failure = e instanceof ClaudeError &&
        !retryableStatus(e.status) && !outOfCredit
      ? { error: "model_rejected", retryable: false }
      : { error: "model_unavailable", retryable: true };
    console.error(
      "assistant-title: claude failed",
      e instanceof ClaudeError ? e.status : (e as Error).name,
    );
    return await store.fail(job, failure);
  }
  src.picture = sent;
  const meta: CallMeta = {
    latency_ms: Math.max(0, Math.round(now() - started)),
    provider: message.provider ?? null,
    prompt_version: PROMPT_VERSION,
    picture_sent: sent,
  };
  const usage: Usage = {
    input_tokens: message.usage.input_tokens +
      (message.usage.cache_read_input_tokens ?? 0) +
      (message.usage.cache_creation_input_tokens ?? 0),
    output_tokens: message.usage.output_tokens,
    cost_usd: costUsd(model, message.usage),
  };
  const fail = (failure: Failure) =>
    store.fail(job, { model, usage, meta, ...failure });
  if (message.stop_reason === "refusal") {
    return await fail({ error: "refused", retryable: false });
  }
  let parsed: unknown = null;
  let parseError = false;
  try {
    // A lone surrogate the model escaped ("\\ud83d") is not valid Unicode for Postgres.
    parsed = JSON.parse(
      textOf(message),
      (_, x) => typeof x === "string" ? x.toWellFormed() : x,
    );
  } catch {
    parseError = true;
  }
  const rawTitle = parsed && typeof parsed === "object"
    ? (parsed as { title?: unknown }).title
    : undefined;
  const empty = typeof rawTitle === "string" && !rawTitle.trim();
  let value = parsed;
  if (empty && web) {
    // H14: a web page always has its own name; the model's empty answer falls back to it.
    const fallback = webFallback(src);
    if (fallback) value = { ...(parsed as object), title: fallback };
  }
  const judged = judge(value, type, {
    title: item.title ?? null,
    note: item.note ?? null,
    noteLength: item.note_length ?? null,
    tags: job.inputs.tags ?? null,
    collections: job.inputs.collections ?? null,
    memberOf: job.inputs.member_of ?? null,
    source: src,
  });
  if ("unsupported" in judged) {
    // H13: with no picture, a name the text does not support is made up.
    return await fail({
      error: "nothing_to_name",
      retryable: false,
      meta: { ...meta, reason: "title_not_in_text" },
    });
  }
  const result = "result" in judged ? judged.result : null;
  if (!result && empty) {
    // H14: an empty name is asked for once more when there was a picture or telling text.
    // job.attempts too: before 0042 the claim sends no previous_error (and nothing caps it).
    const again = !retryEmpty && job.attempts < MAX_INVALID_ATTEMPTS &&
      (sent || usableText(src));
    return await fail(
      again
        ? { error: "empty_title", retryable: true }
        : { error: "nothing_to_name", retryable: false },
    );
  }
  if (!result && message.stop_reason === "max_tokens") {
    // The answer was cut off: asking again would be cut off again, and paid for again.
    return await fail({ error: "output_cut", retryable: false });
  }
  if (!result) {
    // H16: one more try at most; the reason is logged with the call.
    const reason = parseError
      ? "json_parse"
      : "invalid" in judged
      ? judged.invalid
      : "schema";
    return await store.fail(job, {
      error: "model_output_invalid",
      retryable: job.attempts < MAX_INVALID_ATTEMPTS,
      model,
      usage,
      meta: { ...meta, reason },
    });
  }
  if (result.facts?.formatted) {
    // The library writes the tidied text only while the note is still the text it was made from.
    result.facts.formatted_from = await sha256Hex(item.note ?? "");
  }
  let status: string;
  try {
    status = await store.complete(job, {
      title: result.title,
      facts: result.facts,
      ...(result.tags ? { tags: result.tags } : {}),
      basis: item.title ?? null,
      model,
      usage,
      meta,
    });
  } catch (e) {
    // The reply was paid for: log it through ai_title_fail, and try the job again later.
    console.error("assistant-title: complete failed", (e as Error).name);
    return await fail({ error: "record_failed", retryable: true });
  }
  if (status === "invalid") {
    // The server refused the output (ai_title_complete logged the call): do not pay for it again.
    return await store.fail(job, { error: "output_refused", retryable: false });
  }
  return status;
}

/** Runs fn over items with at most `limit` at once. */
async function pool<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let next = 0;
  const lanes = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) await fn(items[next++]);
    },
  );
  await Promise.all(lanes);
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const given = req.headers.get(SECRET_HEADER) ?? "";
  if (!deps.secret || !given || !(await secretMatches(given, deps.secret))) {
    return json(401, { error: "unauthorized" });
  }
  await req.body?.cancel();
  const claude = deps.claude;
  if (!claude) return json(503, { error: "model_not_configured" });

  const now = deps.now ?? Date.now;
  const started = now();
  const counts = { claimed: 0, done: 0, queued: 0, failed: 0 };
  let errors = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (now() - started > BUDGET_MS) break;
    const jobs = await deps.store.claim(MAX_JOBS, VT_SECONDS);
    if (!jobs.length) break;
    counts.claimed += jobs.length;
    await pool(jobs, CONCURRENCY, async (job) => {
      let outcome: Outcome;
      try {
        const status = await runJob(
          job,
          claude,
          deps.store,
          deps.model ?? MODELS.tag,
          now,
        );
        outcome = status === "done" || status === "queued" ||
            status === "failed"
          ? status
          : "error";
      } catch (e) {
        // The claim lapses and job_claim hands the job out again (the attempt counts).
        console.error("assistant-title: job failed", (e as Error).name);
        outcome = "error";
      }
      if (outcome === "error") errors++;
      else counts[outcome]++;
    });
    if (jobs.length < MAX_JOBS) break;
  }
  if (errors) console.error(`assistant-title: ${errors} job(s) not recorded`);
  return json(200, errors ? { ...counts, errors } : counts);
}

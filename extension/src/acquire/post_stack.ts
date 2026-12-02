// Post stacks (WP-10.24, R-27, ADR-0016): images saved from one X, Instagram or Threads post stack
// by themselves on every device. The stack id is uuidv5(NS_POST_STACK, '<user_id>:<canonical post
// URL>') (tools/fixtures/uuid-namespaces.json), so two devices of one account that save from one
// post write one stack row without talking to each other. The user id is in the name because
// stacks.id is global on the server: two accounts saving from one public post must not share a
// row (the second would be refused as another user's stack), nor learn that the other saved it. The stack's name is left empty: every client shows the
// handle from source_url, so no capture overwrites a name the user gave the stack.
import { uuidV5 } from '../sync/tags';

export const NS_POST_STACK = '81145739-94fe-45a8-a2c0-abcb0d9d251e';

export type PostSite = 'x' | 'instagram' | 'threads';

export interface PostStack {
  /** https, the site's canonical host, the post's path; no query or fragment. */
  url: string;
  /** "@handle", or null when the URL does not name the account (an Instagram /p/ link). */
  handle: string | null;
  site: PostSite;
}

const HOSTS: Record<string, PostSite> = {
  'x.com': 'x',
  'www.x.com': 'x',
  'mobile.x.com': 'x',
  'twitter.com': 'x',
  'www.twitter.com': 'x',
  'mobile.twitter.com': 'x',
  'instagram.com': 'instagram',
  'www.instagram.com': 'instagram',
  'm.instagram.com': 'instagram',
  'threads.net': 'threads',
  'www.threads.net': 'threads',
  'threads.com': 'threads',
  'www.threads.com': 'threads',
};

const HANDLE = '[A-Za-z0-9_.]{1,30}';
const CODE = '[A-Za-z0-9_-]{5,64}';
const X_POST = new RegExp(`^/(${HANDLE})/status/(\\d{1,25})(?:/|$)`);
const IG_POST = new RegExp(`^/(?:(${HANDLE})/)?(p|reel)/(${CODE})(?:/|$)`);
const THREADS_POST = new RegExp(`^/@(${HANDLE})/post/(${CODE})(?:/|$)`);
/** Handles that are site paths, not accounts. */
const NOT_HANDLES = new Set(['i', 'home', 'explore', 'search', 'settings', 'p', 'reel', 'reels']);

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * A member's stack_key from its save time: eight base-62 digits of the ms, then "V" so the key never
 * ends in "0" (core/sortKey.ts reads keys as fractions). Images of a post sort in the order they
 * were saved, on every device, without reading the other members; a later reorder on the web puts
 * keys between these.
 */
export function postStackKey(ms: number): string {
  let value = Math.max(0, Math.floor(ms));
  let out = '';
  for (let i = 0; i < 8; i++) {
    out = DIGITS[value % 62] + out;
    value = Math.floor(value / 62);
  }
  return out + 'V';
}

/** The post a URL points at, or null when it is not an X, Instagram or Threads post. */
export function postStack(raw: string | null | undefined): PostStack | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const site = HOSTS[parsed.hostname.toLowerCase()];
  if (!site) return null;
  const path = parsed.pathname;
  let url: string;
  let handle: string | null;
  if (site === 'x') {
    const m = X_POST.exec(path);
    if (!m || NOT_HANDLES.has(m[1].toLowerCase())) return null;
    handle = m[1].toLowerCase();
    url = `https://x.com/${handle}/status/${m[2]}`;
  } else if (site === 'instagram') {
    const m = IG_POST.exec(path);
    if (!m || (m[1] && NOT_HANDLES.has(m[1].toLowerCase()))) return null;
    handle = m[1] ? m[1].toLowerCase() : null;
    url = `https://www.instagram.com/${m[2]}/${m[3]}/`;
  } else {
    const m = THREADS_POST.exec(path);
    if (!m) return null;
    handle = m[1].toLowerCase();
    url = `https://www.threads.com/@${handle}/post/${m[2]}`;
  }
  return { url, handle: handle ? `@${handle}` : null, site };
}

/** The stack id of a post for one account: uuidv5(NS_POST_STACK, '<user_id>:<canonical url>'). */
export function postStackId(userId: string, canonicalUrl: string): string {
  return uuidV5(NS_POST_STACK, `${userId.toLowerCase()}:${canonicalUrl}`);
}

/** The page is on X, Instagram or Threads, where an image may sit in a post. */
export function onPostSite(raw: string | null | undefined): boolean {
  try {
    return Boolean(raw && HOSTS[new URL(raw).hostname.toLowerCase()]);
  } catch {
    return false;
  }
}

/** The enclosing post's permalink when it is a post, else the page when it is one. */
export function postStackFor(
  postUrl: string | null | undefined,
  pageUrl: string | null | undefined,
): PostStack | null {
  return postStack(postUrl) ?? postStack(pageUrl);
}

/**
 * The permalink of the post that holds the clicked element, read in the page (the save's element inspection runs
 * it there). The nearest link around the image that names a post (an X photo link), else the
 * nearest container holding links to exactly one post (its time link on X); two posts (a quoted
 * post beside the image) or none give null, and the save falls back to the page URL. Self-contained:
 * executeScript serializes the function that calls it, so it uses nothing from this module.
 * Verify at build time: the sites' markup changes; progress.md records what was checked.
 */
export function enclosingPostUrl(target: Element | string): string | null {
  // A string is the token inspect() kept the clicked element under (routes.ts).
  const el =
    typeof target === 'string'
      ? ((globalThis as unknown as { saverTargets?: Map<string, Element> }).saverTargets?.get(
          target,
        ) ?? null)
      : target;
  if (!el) return null;
  const POST =
    /\/status\/\d+|\/(?:p|reel)\/[A-Za-z0-9_-]{5,}|\/@[A-Za-z0-9_.]+\/post\/[A-Za-z0-9_-]{5,}/;
  const key = (href: string) => {
    const m = POST.exec(new URL(href, document.baseURI).pathname);
    return m ? m[0] : null;
  };
  const own = el.closest('a[href]') as HTMLAnchorElement | null;
  if (own && key(own.href)) return own.href;
  let node: Element | null = el.parentElement;
  for (let depth = 0; node && depth < 14; depth++, node = node.parentElement) {
    const links = [...node.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) =>
      key(a.href),
    );
    const posts = new Set(links.map((a) => key(a.href)));
    if (posts.size > 1) return null;
    if (posts.size === 1) {
      const timed = links.find((a) => a.querySelector('time'));
      return (timed ?? links[0]).href;
    }
  }
  return null;
}

// The security headers of the web library (WP-10.3, WP-10.8). Session tokens live in localStorage,
// so the CSP is the main defense against injected script: scripts only from this origin, network
// only to Supabase, saved article HTML only in sandboxed blob: frames (WP-10.6), and the only
// third-party frames are the YouTube (no-cookie) and Vimeo players of a linked video (WP-10.60).
// Workers only from this origin (the cut-out worker, the service worker; no blob: workers).
// 'wasm-unsafe-eval' allows compiling WebAssembly and no other eval: the cut-out model needed it
// until it moved to the hosted `cutout` function (ADR-0021 §2, which drops the model's runtime),
// and Excalidraw still does: its font subsetting (HarfBuzz, woff2) instantiates WebAssembly when a
// board is exported or copied (WP-10.16), so it stays. The cutout function is an Edge Function on
// the Supabase origin, so fal.ai is never contacted from the page. `functionsUrl`: an Edge
// Functions address on another origin (only the e2e build's, vite.config.ts), allowed too.
// `benchUrl`: Bench's address (WP-10.69, "Make Bench project" posts to its import route with the
// session's token), allowed when the build names one (vite.config.ts always does).
/** The video players a linked video embeds (WP-10.60); nothing else is framed. */
export const EMBED_ORIGINS = ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'];

export function securityHeaders(
  supabaseUrl: string,
  functionsUrl?: string,
  benchUrl?: string,
): Record<string, string> {
  const api = new URL(supabaseUrl);
  const ws = `${api.protocol === 'https:' ? 'wss:' : 'ws:'}//${api.host}`;
  const functions = functionsUrl ? new URL(functionsUrl).origin : api.origin;
  const bench = benchUrl ? new URL(benchUrl).origin : null;
  const extra =
    (functions === api.origin ? '' : ` ${functions}`) +
    (bench && bench !== api.origin && bench !== functions ? ` ${bench}` : '');
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${api.origin} ${ws}${extra}`,
    "img-src 'self' blob: data:",
    // A stored video streams from a Storage signed URL (WP-10.60).
    `media-src 'self' blob: ${api.origin}`,
    "font-src 'self'",
    // Saved article HTML in blob: frames; a linked YouTube or Vimeo video in its site's player.
    `frame-src blob: ${EMBED_ORIGINS.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
}

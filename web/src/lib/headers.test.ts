// The web library's security headers (WP-10.3, WP-10.8, WP-10.18, WP-10.63): scripts only from the
// site, plus WebAssembly compilation for Excalidraw's font subsetting ('wasm-unsafe-eval', not
// 'unsafe-eval'; the cut-out model that needed it too is gone, ADR-0021 §2); workers only from the
// site; network only to the site and Supabase (the hosted cut-out is an Edge Function there).
import { describe, expect, it } from 'vitest';
import { securityHeaders } from './headers';

const directives = (csp: string) =>
  Object.fromEntries(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values];
    }),
  );

describe('securityHeaders', () => {
  const h = securityHeaders('https://abc.supabase.co');
  const csp = directives(h['Content-Security-Policy']);

  it("allows WebAssembly for Excalidraw's font subsetting, and no other eval", () => {
    expect(csp['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(h['Content-Security-Policy']).not.toMatch(/'unsafe-eval'/);
  });

  it('runs workers only from the site (the cut-out worker is a built file, not a blob:)', () => {
    expect(csp['worker-src']).toEqual(["'self'"]);
  });

  it('keeps the rest strict', () => {
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['connect-src']).toEqual([
      "'self'",
      'https://abc.supabase.co',
      'wss://abc.supabase.co',
    ]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'none'"]);
    expect(csp['frame-src']).toEqual([
      'blob:',
      'https://www.youtube-nocookie.com',
      'https://player.vimeo.com',
    ]);
    expect(h['X-Frame-Options']).toBe('DENY');
  });

  it('streams stored videos from Storage and frames only the two video players (WP-10.60)', () => {
    expect(csp['media-src']).toEqual(["'self'", 'blob:', 'https://abc.supabase.co']);
    expect(csp['frame-src']).not.toContain('https://www.youtube.com');
    expect(csp['frame-src']).not.toContain('*');
    expect(csp['img-src']).toEqual(["'self'", 'blob:', 'data:']);
  });

  it('uses ws: for a local stack', () => {
    const local = directives(securityHeaders('http://127.0.0.1:54321')['Content-Security-Policy']);
    expect(local['connect-src']).toEqual([
      "'self'",
      'http://127.0.0.1:54321',
      'ws://127.0.0.1:54321',
    ]);
  });

  it('allows an Edge Functions address on another origin only when the build names one', () => {
    const same = directives(
      securityHeaders('https://abc.supabase.co', 'https://abc.supabase.co/functions/v1')[
        'Content-Security-Policy'
      ],
    );
    expect(same['connect-src']).toEqual([
      "'self'",
      'https://abc.supabase.co',
      'wss://abc.supabase.co',
    ]);
    const e2e = directives(
      securityHeaders('http://127.0.0.1:54321', 'http://127.0.0.1:5176/functions/v1')[
        'Content-Security-Policy'
      ],
    );
    expect(e2e['connect-src']).toEqual([
      "'self'",
      'http://127.0.0.1:54321',
      'ws://127.0.0.1:54321',
      'http://127.0.0.1:5176',
    ]);
    // Never fal.ai: the page talks only to the Supabase origin.
    expect(h['Content-Security-Policy']).not.toMatch(/fal\.(ai|run|media)/);
  });

  it('allows Bench’s origin when the build names it (WP-10.69, Make Bench project)', () => {
    const bench = directives(
      securityHeaders(
        'https://abc.supabase.co',
        undefined,
        'https://bench.bench-hub.workers.dev/some/path',
      )['Content-Security-Policy'],
    );
    expect(bench['connect-src']).toEqual([
      "'self'",
      'https://abc.supabase.co',
      'wss://abc.supabase.co',
      'https://bench.bench-hub.workers.dev',
    ]);
    // Only connect-src: Bench is never a script, frame or image source.
    expect(bench['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(bench['frame-src']).not.toContain('https://bench.bench-hub.workers.dev');
  });
});

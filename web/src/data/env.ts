// The engine environment of the web library: platform `web` (WP-10.1), this tab's clock and
// network state, and the Supabase project the build was made for.
import type { EngineEnv } from '@saver/extension/sync/engine';

/** "Web · Firefox on macOS": the device name the Mac shows for this browser. */
export function deviceName(userAgent: string = navigator.userAgent): string {
  const browser = /Firefox\//.test(userAgent)
    ? 'Firefox'
    : /Edg\//.test(userAgent)
      ? 'Edge'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  // An iPhone says "like Mac OS X" and Android says "Linux", so they are checked first.
  const os = /iPhone|iPad|iPod/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : null;
  return os ? `Web · ${browser} on ${os}` : `Web · ${browser}`;
}

export function browserEnv(): EngineEnv {
  return {
    supabaseUrl: __SUPABASE_URL__,
    anonKey: __SUPABASE_ANON_KEY__,
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    online: () => navigator.onLine,
    platform: 'web',
    deviceName: deviceName(),
    appVersion: __APP_VERSION__,
  };
}

/** Email and password sign-in is offered only against a local stack (dev and e2e). */
export function passwordSignInAllowed(url: string = __SUPABASE_URL__): boolean {
  const host = new URL(url).hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

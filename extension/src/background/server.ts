// The Supabase server the extension talks to: the one compiled into the build (the local stack
// unless SAVER_SUPABASE_URL was set), or the one the user set in the options page. The choice is
// in browser.storage.local, not in user_settings: it is per install and never syncs.
import type { KeyValueStore } from '../sync/auth';

export const SERVER_KEY = 'saver.server';

export interface Server {
  /** Project URL without a trailing slash, for example http://127.0.0.1:54321. */
  url: string;
  /** The publishable (anon) key of the project. */
  anonKey: string;
}

/** The server compiled into the build (vite.config.ts). */
export function defaultServer(): Server {
  return { url: __SUPABASE_URL__, anonKey: __SUPABASE_ANON_KEY__ };
}

/** The URL as the client needs it, or null when it is not an http or https URL. */
export function normalizeServerUrl(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, '');
}

export function isDefaultServer(server: Server): boolean {
  const d = defaultServer();
  return server.url === d.url && server.anonKey === d.anonKey;
}

export async function readServer(kv: KeyValueStore): Promise<Server> {
  const raw = await kv.get(SERVER_KEY);
  if (!raw) return defaultServer();
  try {
    const parsed = JSON.parse(raw) as Partial<Server>;
    const url = typeof parsed.url === 'string' ? normalizeServerUrl(parsed.url) : null;
    if (url && typeof parsed.anonKey === 'string' && parsed.anonKey) {
      return { url, anonKey: parsed.anonKey };
    }
  } catch {
    // A broken value falls back to the default.
  }
  return defaultServer();
}

/** `null` returns to the build default. */
export async function writeServer(kv: KeyValueStore, server: Server | null): Promise<void> {
  if (!server || isDefaultServer(server)) await kv.remove(SERVER_KEY);
  else await kv.set(SERVER_KEY, JSON.stringify(server));
}

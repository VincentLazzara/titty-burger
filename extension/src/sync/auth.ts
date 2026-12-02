// Sign-in and the session (docs/dev-plan/02 §11, S1). supabase-js keeps the one active session in
// a key-value store: `browser.storage.local` in the extension, so the session and the PKCE
// verifier survive an event-page restart. Tokens are refreshed by the `alarms` handler and after
// an HTTP 401, never by a timer (autoRefreshToken is off: timers die with the event page).
import {
  createClient,
  isAuthRetryableFetchError,
  type Session,
  type SupabaseClient,
} from '@supabase/supabase-js';

/** A string key-value store: browser.storage.local in the extension, a Map in tests. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryKeyValueStore implements KeyValueStore {
  readonly values = new Map<string, string>();
  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.values.set(key, value);
  }
  async remove(key: string) {
    this.values.delete(key);
  }
}

export interface AuthSession {
  userId: string;
  email: string | null;
  accessToken: string;
  expiresAt: number | null;
}

export interface AuthOptions {
  supabaseUrl: string;
  anonKey: string;
  storage: KeyValueStore;
  storageKey?: string;
  fetch?: typeof fetch;
}

export const AUTH_STORAGE_KEY = 'saver-auth';
/**
 * The longest a request to the auth server may take (phase 8): one that never answers fails as
 * AuthUnavailable, so a caller waiting for a token goes on and the session is kept.
 */
export const AUTH_TIMEOUT_MS = 30_000;
/**
 * The longest a refresh-token grant may take (phase 9). GoTrue rotates the refresh token when it
 * applies the grant, so giving up on a slow answer would keep the old token, and its next use
 * after `refresh_token_reuse_interval` revokes the session (the user is signed out). GoTrue
 * answers or fails within seconds; an answer missing after this long was lost on the way.
 */
export const AUTH_REFRESH_TIMEOUT_MS = 300_000;

function isRefreshGrant(input: Parameters<typeof fetch>[0]): boolean {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(href);
    return (
      url.pathname.endsWith('/token') && url.searchParams.get('grant_type') === 'refresh_token'
    );
  } catch {
    return false;
  }
}

/**
 * fetch whose requests fail after `ms` (a refresh-token grant after AUTH_REFRESH_TIMEOUT_MS)
 * unless the caller passed its own signal.
 */
function timed(base: typeof fetch, ms: number): typeof fetch {
  return (input, init) => {
    if (init?.signal) return base(input, init);
    const limit = isRefreshGrant(input) ? AUTH_REFRESH_TIMEOUT_MS : ms;
    return base(input, { ...init, signal: AbortSignal.timeout(limit) });
  };
}

/** The auth server did not answer (network or HTTP 5xx). The stored session can still be good. */
export class AuthUnavailable extends Error {}

function unavailableOnly(error: unknown): null {
  if (error instanceof AuthUnavailable) throw error;
  return null;
}

function toAuthSession(session: Session | null): AuthSession | null {
  if (!session) return null;
  return {
    userId: session.user.id,
    email: session.user.email ?? null,
    accessToken: session.access_token,
    expiresAt: session.expires_at ?? null,
  };
}

export class Auth {
  readonly client: SupabaseClient;
  readonly storageKey: string;

  constructor(readonly options: AuthOptions) {
    this.storageKey = options.storageKey ?? AUTH_STORAGE_KEY;
    const storage = options.storage;
    this.client = createClient(options.supabaseUrl, options.anonKey, {
      auth: {
        flowType: 'pkce',
        storage: {
          getItem: (key) => storage.get(key),
          setItem: (key, value) => storage.set(key, value),
          removeItem: (key) => storage.remove(key),
        },
        storageKey: this.storageKey,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: timed(
          options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
          AUTH_TIMEOUT_MS,
        ),
      },
    });
  }

  /**
   * The stored session (refreshed first when it is about to expire). Throws AuthUnavailable when
   * that refresh did not reach the auth server: supabase-js then keeps the session in storage.
   */
  async current(): Promise<AuthSession | null> {
    const { data, error } = await this.client.auth.getSession();
    if (!data.session && isAuthRetryableFetchError(error)) throw new AuthUnavailable(error.message);
    return toAuthSession(data.session);
  }

  /**
   * The access token of `userId`'s session, or null when the active session belongs to someone
   * else or is gone. `refresh` asks the server for a new one with the refresh token. Throws
   * AuthUnavailable when the auth server did not answer, so the caller does not end the session.
   */
  async accessToken(userId: string, options?: { refresh?: boolean }): Promise<string | null> {
    const session = await this.current().catch(unavailableOnly);
    if (!session || session.userId !== userId) return null;
    if (!options?.refresh) return session.accessToken;
    const { data, error } = await this.client.auth.refreshSession();
    if (isAuthRetryableFetchError(error)) throw new AuthUnavailable(error.message);
    if (error || !data.session || data.session.user.id !== userId) return null;
    return data.session.access_token;
  }

  async signInWithPassword(email: string, password: string): Promise<AuthSession> {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data.session) throw error ?? new Error('sign-in returned no session');
    return toAuthSession(data.session)!;
  }

  /** PKCE step 1: the Google authorize URL. The code verifier is kept in the store. */
  async oauthUrl(redirectTo: string): Promise<string> {
    const { data, error } = await this.client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error || !data.url) throw error ?? new Error('no authorize URL');
    return data.url;
  }

  /** PKCE step 2: the redirect URL that `identity.launchWebAuthFlow` returned. */
  async finishOAuth(responseUrl: string): Promise<AuthSession> {
    const url = new URL(responseUrl);
    const code = url.searchParams.get('code');
    if (!code) {
      const hash = new URLSearchParams(url.hash.slice(1));
      const reason =
        url.searchParams.get('error_description') ??
        hash.get('error_description') ??
        'The sign-in page returned no code.';
      throw new Error(reason);
    }
    const { data, error } = await this.client.auth.exchangeCodeForSession(code);
    if (error || !data.session) throw error ?? new Error('code exchange returned no session');
    return toAuthSession(data.session)!;
  }

  /** Refreshes the session when it expires within `marginSeconds`. Returns false on failure. */
  async refreshIfDue(marginSeconds: number, nowMs = Date.now()): Promise<boolean> {
    const session = await this.current().catch(() => null);
    if (!session) return false;
    if (session.expiresAt !== null && session.expiresAt * 1000 - nowMs > marginSeconds * 1000) {
      return true;
    }
    const { error } = await this.client.auth.refreshSession();
    return !error;
  }

  /** Revokes the refresh token on the server when it can, and forgets the session. */
  async signOut(): Promise<void> {
    await this.client.auth.signOut({ scope: 'local' }).catch(() => undefined);
    await this.options.storage.remove(this.storageKey);
  }
}

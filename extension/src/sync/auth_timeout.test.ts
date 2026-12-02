// vitest:auth_timeout (phase 8, WP-10.18 follow-up; phase 9): a request to the auth server that
// never answers ends after a time limit as AuthUnavailable (the auth server did not answer; the
// session is kept), so a caller waiting for a token (sync, the download queue, the web library's
// cut-out queue) goes on. A refresh-token grant gets a much longer limit than the other calls: a
// refresh GoTrue already applied rotated the refresh token, and dropping its slow answer would
// keep the old token, whose next use after the reuse interval signs the user out (phase-9
// review #2).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_REFRESH_TIMEOUT_MS,
  AUTH_TIMEOUT_MS,
  Auth,
  AuthUnavailable,
  MemoryKeyValueStore,
} from './auth';

const USER = '0192f000-0000-7000-8000-0000000a07e1';

/**
 * AbortSignal.timeout on the fake clock; records the limit asked for by each request URL. The
 * fetch never answers and fails only when its signal aborts.
 */
function hangingAuth(storage: MemoryKeyValueStore) {
  const limits: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    limits.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
  const urls: string[] = [];
  const auth = new Auth({
    supabaseUrl: 'http://127.0.0.1:54321',
    anonKey: 'anon',
    storage,
    fetch: ((url: string, init?: RequestInit) => {
      urls.push(String(url));
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }) as typeof fetch,
  });
  return { auth, limits, urls };
}

async function storeSession(storage: MemoryKeyValueStore) {
  const session = {
    access_token: 'access',
    refresh_token: 'refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: USER, aud: 'authenticated', email: 'a@example.com', app_metadata: {} },
  };
  await storage.set('saver-auth', JSON.stringify(session));
}

/** Follows a promise without awaiting it: 'pending', 'resolved' or the rejection. */
function track(p: Promise<unknown>) {
  const state: { outcome: unknown } = { outcome: 'pending' };
  p.then(
    () => (state.outcome = 'resolved'),
    (error: unknown) => (state.outcome = error),
  );
  return state;
}

describe('a request to the auth server that never answers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a token refresh waits well past the other calls, then fails as AuthUnavailable and keeps the session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const storage = new MemoryKeyValueStore();
    await storeSession(storage);
    const { auth, limits, urls } = hangingAuth(storage);
    expect(await auth.accessToken(USER)).toBe('access');
    const refresh = track(auth.accessToken(USER, { refresh: true }));
    // Still waiting for GoTrue's answer after the other calls' limit, and long after.
    await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS * 4);
    expect(refresh.outcome).toBe('pending');
    for (let i = 0; i < 400 && refresh.outcome === 'pending'; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(refresh.outcome).toBeInstanceOf(AuthUnavailable);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.includes('grant_type=refresh_token'))).toBe(true);
    expect(limits.length).toBe(urls.length);
    expect(limits.every((ms) => ms === AUTH_REFRESH_TIMEOUT_MS)).toBe(true);
    expect(await storage.get('saver-auth')).not.toBeNull();
  });

  it('the refresh limit is far longer than the other calls', () => {
    expect(AUTH_REFRESH_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * AUTH_TIMEOUT_MS);
  });

  it('other calls (a password sign-in) keep the short limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const storage = new MemoryKeyValueStore();
    const { auth, limits, urls } = hangingAuth(storage);
    const signIn = track(auth.signInWithPassword('a@example.com', 'x'));
    for (let i = 0; i < 60 && signIn.outcome === 'pending'; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(signIn.outcome).toBeInstanceOf(Error);
    expect(urls[0]).toContain('grant_type=password');
    expect(limits[0]).toBe(AUTH_TIMEOUT_MS);
  });
});

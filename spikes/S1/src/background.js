import { createClient } from '@supabase/supabase-js';

const LOG_KEY = 's1.log';
const LOG_MAX = 300;
const bootedAt = Date.now();

async function log(event, data) {
  const { [LOG_KEY]: old = [] } = await browser.storage.local.get(LOG_KEY);
  old.push({ t: new Date().toISOString(), event, data });
  await browser.storage.local.set({ [LOG_KEY]: old.slice(-LOG_MAX) });
}

const storage = {
  async getItem(key) {
    const r = await browser.storage.local.get(key);
    return r[key] ?? null;
  },
  async setItem(key, value) {
    await browser.storage.local.set({ [key]: value });
  },
  async removeItem(key) {
    await browser.storage.local.remove(key);
  },
};

const supabase = createClient(__S1_URL__, __S1_ANON_KEY__, {
  auth: {
    flowType: 'pkce',
    storage,
    storageKey: 'sb-s1-auth',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

supabase.auth.onAuthStateChange((event, session) => {
  void log('auth-event', { event, user: session?.user?.email ?? null, expires_at: session?.expires_at ?? null });
});

function describe(session) {
  if (!session) return null;
  return {
    user: session.user?.email,
    provider: session.user?.app_metadata?.provider,
    expires_at: new Date(session.expires_at * 1000).toISOString(),
    seconds_left: session.expires_at - Math.floor(Date.now() / 1000),
    access_token_tail: session.access_token.slice(-8),
    refresh_token_tail: session.refresh_token.slice(-6),
  };
}

function redact(url) {
  const u = new URL(url);
  for (const k of ['code', 'access_token', 'refresh_token']) if (u.searchParams.has(k)) u.searchParams.set(k, '<redacted>');
  return u.toString();
}

async function info() {
  const redirectUrl = browser.identity.getRedirectURL();
  const bytes = new TextEncoder().encode(browser.runtime.id);
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  const sha1 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const predicted = `https://${sha1}.extensions.allizom.org/`;
  const data = {
    extension_id: browser.runtime.id,
    redirect_url: redirectUrl,
    predicted_from_sha1_of_id: predicted,
    matches_prediction: redirectUrl === predicted,
    supabase_url: __S1_URL__,
  };
  await log('info', data);
  return data;
}

async function signIn() {
  const redirectTo = browser.identity.getRedirectURL();
  const started = Date.now();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error) {
    await log('signin-error', { stage: 'signInWithOAuth', message: error.message });
    return { ok: false, stage: 'signInWithOAuth', error: error.message };
  }
  const authorize = new URL(data.url);
  await log('signin-start', {
    authorize_host: authorize.host,
    authorize_path: authorize.pathname,
    params: [...authorize.searchParams.keys()],
    redirect_to: authorize.searchParams.get('redirect_to'),
  });

  let responseUrl;
  try {
    responseUrl = await browser.identity.launchWebAuthFlow({ url: data.url, interactive: true });
  } catch (e) {
    await log('signin-error', { stage: 'launchWebAuthFlow', message: String(e), seconds: (Date.now() - started) / 1000 });
    return { ok: false, stage: 'launchWebAuthFlow', error: String(e) };
  }
  await log('signin-redirected', { url: redact(responseUrl), seconds: (Date.now() - started) / 1000 });

  const parsed = new URL(responseUrl);
  const code = parsed.searchParams.get('code');
  if (!code) {
    const reason = parsed.searchParams.get('error_description') || parsed.hash || 'no code in the redirect URL';
    await log('signin-error', { stage: 'redirect', message: reason });
    return { ok: false, stage: 'redirect', error: reason };
  }
  const exchanged = await supabase.auth.exchangeCodeForSession(code);
  if (exchanged.error) {
    await log('signin-error', { stage: 'exchangeCodeForSession', message: exchanged.error.message });
    return { ok: false, stage: 'exchangeCodeForSession', error: exchanged.error.message };
  }
  const summary = describe(exchanged.data.session);
  await log('signin-ok', summary);
  return { ok: true, session: summary };
}

async function session() {
  const { data, error } = await supabase.auth.getSession();
  const summary = describe(data.session);
  await log('session', { error: error?.message ?? null, session: summary });
  return { error: error?.message ?? null, session: summary };
}

async function refresh() {
  const before = (await supabase.auth.getSession()).data.session;
  const { data, error } = await supabase.auth.refreshSession();
  const result = {
    error: error?.message ?? null,
    before: describe(before),
    after: describe(data.session),
    access_token_changed: before ? before.access_token !== data.session?.access_token : null,
    refresh_token_changed: before ? before.refresh_token !== data.session?.refresh_token : null,
  };
  await log('refresh', result);
  return result;
}

async function signOut() {
  const { error } = await supabase.auth.signOut();
  await log('signout', { error: error?.message ?? null });
  return { error: error?.message ?? null };
}

const handlers = { info, signin: signIn, session, refresh, signout: signOut };

browser.runtime.onMessage.addListener((message) => {
  const handler = handlers[message?.cmd];
  return handler ? handler() : Promise.resolve({ error: 'unknown command' });
});

browser.action.onClicked.addListener(async () => {
  const url = browser.runtime.getURL('s1.html');
  const existing = await browser.tabs.query({ url });
  if (existing.length) await browser.tabs.update(existing[0].id, { active: true });
  else await browser.tabs.create({ url });
});

void (async () => {
  await log('event-page-start', { booted_at: new Date(bootedAt).toISOString() });
  const { data, error } = await supabase.auth.getSession();
  await log('startup-session', { error: error?.message ?? null, session: describe(data.session) });
})();

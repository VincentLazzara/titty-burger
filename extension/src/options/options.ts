// Options page: sign-in and sign-out, signed-out captures, synced settings (user_settings) and
// the optional access to all websites. Google sign-in runs here, in a page that stays open, so a
// suspended event page cannot break it (S1); the event page then adopts the stored session.
import { AMAZON_ORIGINS, type VisitRequest, type VisitsState } from '../background/amazon_visits';
import { isChangedEvent, send, type State } from '../background/messages';
import {
  defaultServer,
  isDefaultServer,
  normalizeServerUrl,
  type Server,
} from '../background/server';
import { readScreenshotOption, writeScreenshotOption } from '../background/screenshot_option';
import { readShelfOption, writeShelfOption } from '../background/drop_shelf';
import { StorageLocal } from '../background/storage';
import { sitePatterns } from '../content/hover/rules';
import { Auth } from '../sync/auth';
import { normalizeHost } from '../sync/tags';
import { element, localize, t } from '../ui/i18n';

const ALL_URLS: browser.permissions.Permissions = { origins: ['<all_urls>'] };
let state: State | null = null;
let unassignedLater = false;

function show(id: string, visible: boolean) {
  element(id).hidden = !visible;
}

function notice(text: string | null) {
  const el = element('account-notice');
  el.textContent = text ?? '';
  el.hidden = !text;
}

function syncText(s: State): string {
  const parts: string[] = [];
  if (!s.online || s.lastError === 'offline') parts.push(t('syncOffline'));
  else if (s.lastError && !['session', 'network'].includes(s.lastError) && !s.stopped) {
    parts.push(t('syncFailed', s.lastError));
  }
  if (s.paused > 0) parts.push(t('syncAttention', s.paused));
  if (s.pending > 0) parts.push(t('syncPending', s.pending));
  else if (s.paused === 0 && s.online && !s.lastError) parts.push(t('syncDone'));
  if (s.clockSkewSeconds) parts.push(t('clockOff', Math.round(Math.abs(s.clockSkewSeconds) / 60)));
  return parts.join(' ');
}

function render() {
  const s = state;
  if (!s) return;
  const needsSignIn = !s.signedIn || s.session !== 'valid';
  element('account-status').textContent = s.signedIn
    ? t('signedInAs', s.email ?? s.userId ?? '')
    : t('signedOut');
  if (s.stopped === 'upgrade_required') notice(t('upgradeRequired'));
  else if (s.stopped === 'account_deleted') notice(t('accountDeleted'));
  else if (s.signedIn && s.session === 'expired') notice(t('sessionExpired'));
  else notice(null);
  show('signed-out', needsSignIn);
  show('signed-in', s.signedIn);
  show('password-sign-in', needsSignIn);
  element('sync-status').textContent = s.signedIn ? syncText(s) : '';
  renderServer(s);

  show('unassigned', s.signedIn && s.unassigned > 0 && !unassignedLater);
  element('unassigned-text').textContent = t('unassignedPrompt', s.unassigned);

  show('settings-sign-in', !s.signedIn);
  element<HTMLFieldSetElement>('settings').disabled = !s.signedIn;
  element<HTMLInputElement>('min-size').value = String(s.settings.min_image_px);
  element<HTMLInputElement>('refresh-enabled').checked = s.settings.refresh_enabled;
  const select = element<HTMLSelectElement>('default-collection');
  select.replaceChildren(new Option(t('defaultCollectionNone'), ''));
  for (const c of s.collections) select.add(new Option(c.name, c.id));
  select.value = s.settings.default_collection_id ?? '';
  renderHoverSites(s.settings.hover_save_sites ?? {});
}

/** The server form shows the server in use; it is locked while an account is signed in. */
function renderServer(s: State) {
  const url = element<HTMLInputElement>('server-url');
  const key = element<HTMLInputElement>('server-key');
  if (document.activeElement !== url && document.activeElement !== key) {
    url.value = s.server.url;
    key.value = s.server.anonKey;
  }
  element<HTMLFieldSetElement>('server-fields').disabled = s.signedIn;
  element('server-status').textContent = s.signedIn
    ? `${t(isDefaultServer(s.server) ? 'serverInUseDefault' : 'serverInUse', s.server.url)} ${t('serverSignOutFirst')}`
    : t(isDefaultServer(s.server) ? 'serverInUseDefault' : 'serverInUse', s.server.url);
}

function serverError(text: string | null) {
  const el = element('server-error');
  el.textContent = text ?? '';
  el.hidden = !text;
}

async function setServer(server: Server | null, permitted: Promise<boolean>) {
  try {
    state = await send<State>({ cmd: 'setServer', server });
    render();
    element('server-status').textContent = t('serverSaved');
    if (server && !(await permitted))
      serverError(t('serverPermissionDenied', new URL(server.url).origin));
  } catch (error) {
    serverError(error instanceof Error ? error.message : String(error));
  }
}

function renderHoverSites(sites: Record<string, boolean>) {
  const list = element('hover-sites');
  const hosts = Object.keys(sites).sort();
  if (!hosts.length) {
    const empty = document.createElement('li');
    empty.className = 'help';
    empty.textContent = t('hoverNoSites');
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(
    ...hosts.map((host) => {
      const li = document.createElement('li');
      li.className = 'row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = `hover-${host}`;
      box.checked = sites[host];
      box.addEventListener('change', () => {
        if (box.checked) void enableHoverSite(host, box);
        else void save({ hover_save_sites: { [host]: false } });
      });
      const label = document.createElement('label');
      label.htmlFor = box.id;
      label.textContent = `${host} · ${t(sites[host] ? 'hoverEnabled' : 'hoverOff')}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = t('hoverRemove');
      remove.addEventListener('click', () => void save({ hover_save_sites: { [host]: null } }));
      li.append(box, label, remove);
      return li;
    }),
  );
}

/**
 * Hover-save runs only on sites that Firefox gave access to (WP-2.16). permissions.request is
 * called first, in the user's click or submit; the site is turned on only when access is given.
 */
function enableHoverSite(host: string, box?: HTMLInputElement): Promise<void> {
  const denied = element('hover-denied');
  denied.hidden = true;
  return browser.permissions.request({ origins: sitePatterns(host) }).then((granted) => {
    if (granted) return save({ hover_save_sites: { [host]: true } });
    denied.textContent = t('hoverSiteDenied', host);
    denied.hidden = false;
    if (box) box.checked = false;
  });
}

async function sendVisits(request: VisitRequest): Promise<VisitsState> {
  const reply = (await browser.runtime.sendMessage(request)) as
    { ok: true; value: VisitsState } | { ok: false; error: string };
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

/** WP-4.7: the switch is on only while Firefox gives access to the Amazon sites. */
function renderVisits(s: VisitsState) {
  element<HTMLInputElement>('amazon-visits').checked = s.on && s.granted;
  const denied = element('amazon-visits-denied');
  denied.textContent = s.on && !s.granted ? t('amazonVisitsNoAccess') : '';
  denied.hidden = !(s.on && !s.granted);
}

/** permissions.request runs first, in the user's click; the switch turns on only with access. */
function setVisits(box: HTMLInputElement) {
  const denied = element('amazon-visits-denied');
  if (!box.checked) {
    void sendVisits({ cmd: 'amazonVisitsSet', on: false }).then(renderVisits);
    return;
  }
  void browser.permissions.request({ origins: [...AMAZON_ORIGINS] }).then(async (granted) => {
    if (!granted) {
      box.checked = false;
      denied.textContent = t('amazonVisitsDenied');
      denied.hidden = false;
      return;
    }
    renderVisits(await sendVisits({ cmd: 'amazonVisitsSet', on: true }));
  });
}

async function save(fields: Record<string, unknown>) {
  state = await send<State>({ cmd: 'saveSettings', fields });
  element('settings-saved').textContent = t('settingsSaved');
  render();
}

async function refresh() {
  state = await send<State>({ cmd: 'state' });
  render();
  renderVisits(await sendVisits({ cmd: 'amazonVisitsGet' }));
  element<HTMLInputElement>('page-screenshots').checked = await readScreenshotOption();
  await renderShelf();
}

/** The drop shelf (WP-10.61) shows only where Firefox gave access; this line says where. */
async function renderShelf() {
  const on = await readShelfOption();
  element<HTMLInputElement>('drop-shelf').checked = on;
  const all = await browser.permissions.contains(ALL_URLS).catch(() => false);
  element('drop-shelf-access').textContent = on
    ? t(all ? 'dropShelfEverywhere' : 'dropShelfSomeSites')
    : '';
}

/** Turning it on asks for access to all websites first, in the click; off needs nothing. */
function setShelf(box: HTMLInputElement) {
  const asked = box.checked ? browser.permissions.request(ALL_URLS) : Promise.resolve(false);
  void asked
    .catch(() => false)
    .then(() => writeShelfOption(box.checked))
    .then(
      () => {
        element('settings-saved').textContent = t('settingsSaved');
        return Promise.all([renderShelf(), renderPermission()]);
      },
      () => (box.checked = !box.checked),
    );
}

async function signInGoogle() {
  const button = element<HTMLButtonElement>('sign-in-google');
  button.disabled = true;
  element('account-status').textContent = t('signingIn');
  try {
    const server = state?.server ?? defaultServer();
    const auth = new Auth({
      supabaseUrl: server.url,
      anonKey: server.anonKey,
      storage: new StorageLocal(),
    });
    const url = await auth.oauthUrl(browser.identity.getRedirectURL());
    const responseUrl = await browser.identity.launchWebAuthFlow({ url, interactive: true });
    await auth.finishOAuth(responseUrl);
    state = await send<State>({ cmd: 'signedIn' });
    render();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    render();
    notice(/cancel|closed/i.test(message) ? t('signInCancelled') : t('signInFailed', message));
  } finally {
    button.disabled = false;
  }
}

/** Email and password sign-in to an account on the server in use (every build). */
function passwordSignIn() {
  const form = document.createElement('form');
  form.className = 'row';
  const field = (id: string, type: string, key: string) => {
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = t(key);
    const input = document.createElement('input');
    input.id = id;
    input.type = type;
    input.autocomplete = 'off';
    return [label, input] as const;
  };
  const heading = document.createElement('p');
  heading.className = 'help';
  heading.textContent = t('passwordSignInHeading');
  const [emailLabel, email] = field('dev-email', 'email', 'emailLabel');
  const [passwordLabel, password] = field('dev-password', 'password', 'passwordLabel');
  const submit = document.createElement('button');
  submit.id = 'dev-submit';
  submit.type = 'submit';
  submit.textContent = t('signInPassword');
  form.append(emailLabel, email, passwordLabel, password, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void (async () => {
      try {
        state = await send<State>({
          cmd: 'signInPassword',
          email: email.value,
          password: password.value,
        });
        render();
      } catch (error) {
        notice(t('signInFailed', error instanceof Error ? error.message : String(error)));
      }
    })();
  });
  element('password-sign-in').replaceChildren(heading, form);
}

async function renderPermission() {
  const granted = await browser.permissions.contains(ALL_URLS);
  element('permission-status').textContent = t(granted ? 'permissionGranted' : 'permissionMissing');
  show('permission-grant', !granted);
  show('permission-revoke', granted);
}

/** The event page builds the file; this page offers it as a download. */
async function exportDiagnostics() {
  const status = element('diagnostics-status');
  status.textContent = '';
  try {
    const text = await send<string>({ cmd: 'exportDiagnostics' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = `saver-diagnostics-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    status.textContent = t('diagnosticsDone');
  } catch (error) {
    status.textContent = t(
      'diagnosticsFailed',
      error instanceof Error ? error.message : String(error),
    );
  }
}

function wire() {
  element('diagnostics-export').addEventListener('click', () => void exportDiagnostics());
  element('sign-in-google').addEventListener('click', () => void signInGoogle());
  element('sign-out').addEventListener('click', () => {
    if (state && state.pending + state.paused > 0) {
      if (!confirm(t('signOutConfirm', state.pending + state.paused))) return;
    }
    void send<State>({ cmd: 'signOut' }).then((s) => {
      state = s;
      render();
    });
  });
  element('sync-now').addEventListener('click', () => {
    void send<State>({ cmd: 'syncNow' }).then((s) => {
      state = s;
      render();
    });
  });
  element('unassigned-add').addEventListener('click', () => {
    void send<number>({ cmd: 'adoptUnassigned' }).then(async (count) => {
      await refresh();
      element('sync-status').textContent = t('unassignedAdded', count);
    });
  });
  element('unassigned-later').addEventListener('click', () => {
    unassignedLater = true;
    render();
  });
  element('min-size').addEventListener('change', () => {
    const value = Math.max(0, Math.round(Number(element<HTMLInputElement>('min-size').value)));
    if (Number.isFinite(value)) void save({ min_image_px: value });
  });
  element('amazon-visits').addEventListener('change', () => {
    setVisits(element<HTMLInputElement>('amazon-visits'));
  });
  // WP-10.12: local to this Firefox, so it saves at once, without the account.
  element('page-screenshots').addEventListener('change', () => {
    const box = element<HTMLInputElement>('page-screenshots');
    void writeScreenshotOption(box.checked).then(
      () => (element('settings-saved').textContent = t('settingsSaved')),
      () => (box.checked = !box.checked),
    );
  });
  element('drop-shelf').addEventListener('change', () => {
    setShelf(element<HTMLInputElement>('drop-shelf'));
  });
  element('refresh-enabled').addEventListener('change', () => {
    void save({ refresh_enabled: element<HTMLInputElement>('refresh-enabled').checked });
  });
  element('default-collection').addEventListener('change', () => {
    const value = element<HTMLSelectElement>('default-collection').value;
    void save({ default_collection_id: value || null });
  });
  element('hover-add').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = element<HTMLInputElement>('hover-site');
    const host = normalizeHost(input.value);
    show('hover-error', host === null);
    if (host === null) return;
    input.value = '';
    void enableHoverSite(host);
  });
  element('server-form').addEventListener('submit', (event) => {
    event.preventDefault();
    serverError(null);
    const url = normalizeServerUrl(element<HTMLInputElement>('server-url').value);
    const anonKey = element<HTMLInputElement>('server-key').value.trim();
    if (!url || !anonKey) {
      serverError(t('serverBadUrl'));
      return;
    }
    // Access to the new origin: permissions.request must be the first call in the handler.
    const origin = new URL(url).origin;
    const permitted =
      origin === new URL(defaultServer().url).origin
        ? Promise.resolve(true)
        : browser.permissions.request({ origins: [`${origin}/*`] });
    void setServer({ url, anonKey }, permitted);
  });
  element('server-default').addEventListener('click', () => {
    serverError(null);
    void setServer(null, Promise.resolve(true));
  });
  element('permission-grant').addEventListener('click', () => {
    // permissions.request must run in the click handler (a user action).
    void browser.permissions.request(ALL_URLS).then(async (granted) => {
      show('permission-denied', !granted);
      await renderPermission();
      await renderShelf();
    });
  });
  element('permission-revoke').addEventListener('click', () => {
    void browser.permissions.remove(ALL_URLS).then(renderPermission).then(renderShelf);
  });
}

browser.runtime.onMessage.addListener((message: unknown) => {
  if (isChangedEvent(message)) void refresh();
  return undefined;
});
localize();
passwordSignIn();
wire();
void renderPermission();
void refresh();

// The multi-image picker page (WP-2.17, CAP-08, TEST-14). It scans the page's top frame for
// image candidates (scan.ts, candidates.ts), shows them in a grid, and saves the selected subset
// to the chosen collection with one request per image, so each tile shows its own outcome.
// The Save click handler asks Firefox for the host permissions the selected images need as its
// first call: Firefox accepts permissions.request only during a user action, and the event page
// cannot ask for them from a message (S2 B7).
import type { HudState } from '../acquire/capture';
import { send, type State } from '../background/messages';
import { element, localize, t } from '../ui/i18n';
import { buildTiles, requestOrigins, type Tile } from './candidates';
import { SCAN_LIMITS, scanPage, type ScanResult } from './scan';
import { outcomeOf, type PickerOutcome, type PickerPage } from './types';

/** Images saved at the same time. */
const CONCURRENCY = 4;

type TileState = 'idle' | 'saving' | PickerOutcome['status'] | 'error';

interface View {
  tile: Tile;
  li: HTMLLIElement;
  box: HTMLInputElement;
  state: TileState;
  outcome: PickerOutcome | null;
}

let page: PickerPage | null = null;
let views: View[] = [];
let running = 0;

function notice(key: string | null, ...args: string[]): void {
  const el = element('notice');
  el.hidden = key === null;
  // Which notice is up: "Scanning" is a passing one, the others end the picker's start.
  el.dataset.key = key ?? '';
  el.textContent = key === null ? '' : t(key, ...args);
}

function updateControls(): void {
  const open = views.filter((v) => v.state === 'idle');
  const selected = open.filter((v) => v.box.checked).length;
  element('count').textContent = t('pickerCount', selected, open.length);
  element<HTMLButtonElement>('save').disabled = selected === 0 || running > 0;
  element<HTMLButtonElement>('select-all').disabled = open.length === 0;
  element<HTMLButtonElement>('select-none').disabled = selected === 0;
  const done = views.filter((v) => v.state !== 'idle' && v.state !== 'saving');
  const saved = done.filter((v) => v.state === 'saved' || v.state === 'duplicate').length;
  element('summary').textContent =
    done.length && running === 0 ? t('pickerSummary', saved, done.length - saved) : '';
}

function sizeText(tile: Tile): string {
  return tile.width !== null && tile.height !== null
    ? t('pickerSize', tile.width, tile.height)
    : t('pickerSizeUnknown');
}

function button(action: string, key: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.action = action;
  b.textContent = t(key);
  b.addEventListener('click', onClick);
  return b;
}

/** Shows a tile's state; "Saved" only follows the event page's reply after the commit. */
function show(view: View, state: TileState, outcome: PickerOutcome | null = view.outcome): void {
  view.state = state;
  view.outcome = outcome;
  view.li.dataset.state = state;
  if (outcome && 'itemId' in outcome) view.li.dataset.item = outcome.itemId;
  view.box.disabled = state !== 'idle';
  if (state !== 'idle') view.box.checked = false;
  const lines: HTMLElement[] = [];
  const line = (cls: string, text: string) => {
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    lines.push(p);
  };
  if (state === 'saving') line('title', t('pickerSaving'));
  if (state === 'error') line('title', t('pickerError'));
  if (outcome?.status === 'saved' && state === 'saved') {
    line('title', t(outcome.screenshot ? 'pickerSavedScreenshot' : 'pickerSaved'));
  }
  if (outcome?.status === 'duplicate') line('title', t('pickerDuplicate'));
  if (outcome?.status === 'failed' && state === 'failed') {
    line('title', t('pickerFailed'));
    if (outcome.screenshotFailed) line('detail', t('pickerScreenshotFailed'));
    else if (outcome.deniedHost) line('detail', t('pickerDenied', outcome.deniedHost));
    else line('detail', t('pickerFailedDetail'));
    if (!view.tile.onPage) line('detail', t('pickerNotOnPage'));
    const actions = document.createElement('div');
    actions.className = 'actions';
    if (outcome.canRetry) actions.append(button('retry', 'pickerRetry', () => retry(view)));
    if (outcome.canScreenshot && view.tile.onPage && !outcome.screenshotFailed) {
      actions.append(button('screenshot', 'pickerScreenshot', () => void screenshot(view)));
    }
    if (actions.childElementCount) lines.push(actions);
  }
  view.li.querySelector('.outcome')!.replaceChildren(...lines);
  updateControls();
}

function tileView(tile: Tile): View {
  const li = document.createElement('li');
  li.className = 'tile';
  li.dataset.key = tile.key;
  li.dataset.src = tile.srcUrl;
  li.dataset.state = 'idle';
  const label = document.createElement('label');
  label.className = 'pick';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.addEventListener('change', updateControls);
  const frame = document.createElement('div');
  frame.className = 'frame';
  frame.dataset.none = t('pickerNoPreview');
  if (tile.preview) {
    const img = document.createElement('img');
    img.alt = tile.alt;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      img.remove();
      frame.classList.add('broken');
    });
    img.src = tile.preview;
    frame.append(img);
  } else {
    frame.classList.add('broken');
  }
  const meta = document.createElement('span');
  meta.className = 'meta';
  const kind = tile.kind === 'background' ? 'pickerKindBackground' : 'pickerKindOg';
  meta.textContent = [sizeText(tile), tile.kind === 'img' ? '' : t(kind)]
    .filter(Boolean)
    .join(' · ');
  label.append(box, frame, meta);
  const outcome = document.createElement('div');
  outcome.className = 'outcome';
  li.append(label, outcome);
  return { tile, li, box, state: 'idle', outcome: null };
}

/** Explains Firefox's prompt while it is open; the prompt itself does not say why. */
async function explainPrompt(origins: string[], answered: () => boolean): Promise<void> {
  const granted = await browser.permissions.contains({ origins }).catch(() => false);
  if (granted || answered()) return;
  const hosts = origins.map((o) => new URL(o.replace('/*', '/')).hostname);
  notice('pickerAsking', hosts.join(', '));
}

async function saveChosen(chosen: View[], origins: string[], request: Promise<boolean>) {
  if (!page) return;
  const target = page;
  running++;
  for (const view of chosen) show(view, 'saving', null);
  let answered = false;
  if (origins.length) void explainPrompt(origins, () => answered);
  await request.catch(() => false);
  answered = true;
  notice(null);
  const batch = crypto.randomUUID();
  const value = element<HTMLSelectElement>('collection').value;
  const collectionId = value === '' ? null : value;
  const queue = [...chosen];
  const worker = async () => {
    for (let view = queue.shift(); view; view = queue.shift()) {
      const { token, srcUrl, urls } = view.tile;
      try {
        const outcome = await send<PickerOutcome>({
          cmd: 'pickerSave',
          batch,
          page: target,
          collectionId,
          image: { token, srcUrl, urls },
        });
        show(view, outcome.status, outcome);
      } catch {
        show(view, 'error', null);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  running--;
  updateControls();
}

function onSave(): void {
  if (!page || running > 0) return;
  const chosen = views.filter((v) => v.state === 'idle' && v.box.checked);
  if (!chosen.length) return;
  const origins = requestOrigins(
    chosen.map((v) => v.tile),
    page.url,
  );
  // The first call in the click handler: Firefox accepts it only during the user action.
  const request = origins.length ? browser.permissions.request({ origins }) : Promise.resolve(true);
  void saveChosen(chosen, origins, request);
}

/** Retry asks again for access the user did not give, then runs routes 1-3 again. */
function retry(view: View): void {
  const outcome = view.outcome;
  if (!page || outcome?.status !== 'failed') return;
  const origins = outcome.deniedHost ? requestOrigins([view.tile], page.url) : [];
  const request = origins.length ? browser.permissions.request({ origins }) : Promise.resolve(true);
  show(view, 'saving');
  void (async () => {
    running++;
    try {
      await request.catch(() => false);
      const reply = await send<HudState>({ cmd: 'imageRetry', itemId: outcome.itemId });
      const next = outcomeOf(reply);
      show(view, next.status, next);
    } catch {
      show(view, 'error', null);
    } finally {
      running--;
      updateControls();
    }
  })();
}

async function screenshot(view: View): Promise<void> {
  const outcome = view.outcome;
  if (outcome?.status !== 'failed') return;
  running++;
  show(view, 'saving');
  try {
    const next = await send<PickerOutcome>({ cmd: 'pickerScreenshot', itemId: outcome.itemId });
    show(view, next.status, next);
  } catch {
    show(view, 'error', null);
  } finally {
    running--;
    updateControls();
  }
}

function wire(): void {
  element('save').addEventListener('click', onSave);
  element('select-all').addEventListener('click', () => {
    for (const v of views) if (v.state === 'idle') v.box.checked = true;
    updateControls();
  });
  element('select-none').addEventListener('click', () => {
    for (const v of views) v.box.checked = false;
    updateControls();
  });
  element('close').addEventListener('click', () => window.close());
}

function fillCollections(state: State): void {
  const select = element<HTMLSelectElement>('collection');
  select.replaceChildren(
    new Option(t('pickerInbox'), ''),
    ...state.collections.map((c) => new Option(c.name, c.id)),
  );
  const remembered = state.settings.default_collection_id;
  select.value = state.collections.some((c) => c.id === remembered) ? remembered! : '';
}

async function main(): Promise<void> {
  localize();
  wire();
  updateControls();
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const stateRequest = send<State>({ cmd: 'state' });
  let tab: browser.tabs.Tab;
  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    notice('pickerNoTab');
    return;
  }
  notice('pickerScanning');
  let scan: ScanResult | undefined;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: scanPage,
      args: [`picker-${crypto.randomUUID()}`, SCAN_LIMITS],
    });
    scan = injection?.result as ScanResult | undefined;
  } catch {
    scan = undefined;
  }
  if (!scan) {
    notice('pickerScanFailed');
    return;
  }
  notice(null);
  const state = await stateRequest;
  page = {
    tabId,
    windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
    url: scan.url,
    title: scan.title || tab.title || null,
  };
  element('page').textContent = [page.title, page.url].filter(Boolean).join(' · ');
  if (!state.signedIn) {
    element('account').textContent = t('pickerSignedOut');
    element('account').hidden = false;
  }
  fillCollections(state);
  views = buildTiles(scan.entries, state.settings.min_image_px).map(tileView);
  element('grid').replaceChildren(...views.map((v) => v.li));
  const empty = element('empty');
  empty.textContent = t('pickerNone', state.settings.min_image_px);
  empty.hidden = views.length > 0;
  document.body.dataset.ready = 'true';
  updateControls();
}

void main();

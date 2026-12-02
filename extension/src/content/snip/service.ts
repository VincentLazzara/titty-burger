// The in-page region snip on the event page (CAP-04, CAP-06). The command injects content/snip.js
// into the tab (the shortcut grants activeTab). The page draws the region; the event page captures
// it with tabs.captureVisibleTab, keeps it as a draft, and answers the preview's edits, Save and
// Cancel. Nothing is kept in memory: the drafts database holds every state, so the event page can
// stop between steps. An unfinished draft opens again at the next snip command.
import { errorFields, type Logger } from '../../background/log';
import { sha256Hex } from '../../blob/sha256';
import { drafts as sharedDrafts, type Drafts } from '../../panel/drafts';
import { UNASSIGNED } from '../../sync/db';
import type { Account } from '../../sync/engine';
import { uuid7 } from '../../sync/hlc';
import type { Install } from '../../sync/install';
import { captureScale, isClick, type Rect } from './geometry';
import { cleanFields, type SnipFields } from './fields';
import {
  isSnipDraft,
  rememberedCollection,
  saveSnip,
  type SavedSnip,
  type SnipDraft,
} from './save';

export const SNIP_COMMAND = 'region-snip';
const SNIP_SCRIPT = '/content/snip.js';

export type SnipRequest =
  | { cmd: 'snipCapture'; tabId: number; windowId: number; rect: Rect; devicePixelRatio: number }
  | { cmd: 'snipOpen'; draftId: string }
  | { cmd: 'snipUpdate'; draftId: string; fields: SnipFields }
  | { cmd: 'snipSave'; draftId: string; fields: SnipFields }
  | { cmd: 'snipCancel'; draftId: string };

/** What the preview shows for a draft. */
export interface SnipPreview {
  draftId: string;
  png: Uint8Array;
  width: number;
  height: number;
  sourceTitle: string | null;
  fields: SnipFields;
  collections: { id: string; name: string }[];
  /** The draft is an unfinished one from an earlier snip. */
  reopened: boolean;
  updatedAt: string;
}

/**
 * The argument of saverSnip.start() in the page. scripting.executeScript passes arguments as
 * JSON, so an unfinished draft is named here and its PNG comes back through snipOpen.
 */
export interface SnipStart {
  tabId: number;
  windowId: number;
  /** The id of an unfinished draft to open again, or null for the crosshair. */
  reopen: string | null;
}

export interface SnipSaved extends SavedSnip {
  /** Saved while signed out: it syncs after sign-in. */
  signedOut: boolean;
}

export interface SnipDeps {
  install(): Promise<Install>;
  log: Logger;
  sync(): void;
  drafts?: () => Drafts;
}

const httpUrl = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : null);

/** Width and height from the PNG IHDR chunk. */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24 || png[12] !== 0x49 || png[13] !== 0x48) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function validRect(rect: Rect | undefined): rect is Rect {
  return (
    !!rect &&
    [rect.x, rect.y, rect.width, rect.height].every((v) => Number.isFinite(v)) &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    !isClick(rect)
  );
}

export class SnipService {
  constructor(private readonly deps: SnipDeps) {}

  private drafts(): Drafts {
    return (this.deps.drafts ?? sharedDrafts)();
  }

  private async account(): Promise<Account> {
    return (await this.deps.install()).captureTarget();
  }

  /** The command handler: an unfinished draft of the account opens first, else the crosshair. */
  async start(tab: browser.tabs.Tab | undefined): Promise<void> {
    if (tab?.id === undefined || tab.windowId === undefined) return;
    const tabId = tab.id;
    try {
      await browser.scripting.executeScript({ target: { tabId }, files: [SNIP_SCRIPT] });
    } catch (error) {
      // about: pages, addons.mozilla.org and other pages where content scripts cannot run.
      this.deps.log.log('info', 'capture', 'snip_unavailable', errorFields(error));
      return;
    }
    const account = await this.account();
    const reopen = await this.unfinished(account, tab);
    const start: SnipStart = { tabId, windowId: tab.windowId, reopen: reopen?.id ?? null };
    await browser.scripting.executeScript({
      target: { tabId },
      args: [start],
      func: (s: unknown) => {
        (globalThis as unknown as { saverSnip?: { start(s: unknown): void } }).saverSnip?.start(s);
      },
    });
    this.deps.log.log('info', 'capture', 'snip_started', { reopened: reopen !== null });
  }

  /** The account's newest unfinished snip draft that no other tab shows; this page's first. */
  private async unfinished(account: Account, tab: browser.tabs.Tab): Promise<SnipDraft | null> {
    const list = (await this.drafts().list(account.userId, 'snip')).filter(isSnipDraft);
    const url = httpUrl(tab.url) ?? '';
    const ordered = [...list.filter((d) => d.url === url), ...list.filter((d) => d.url !== url)];
    for (const draft of ordered) {
      if (draft.tabId !== null && draft.tabId !== tab.id && (await this.shownIn(draft))) continue;
      return draft;
    }
    return null;
  }

  /** True when the draft's own tab still shows its preview. */
  private async shownIn(draft: SnipDraft): Promise<boolean> {
    try {
      const [injection] = await browser.scripting.executeScript({
        target: { tabId: draft.tabId! },
        func: () =>
          (
            globalThis as unknown as { saverSnip?: { shows(): string | null } }
          ).saverSnip?.shows() ?? null,
      });
      return injection?.result === draft.id;
    } catch {
      return false;
    }
  }

  private async preview(account: Account, draft: SnipDraft, reopened: boolean) {
    const collections = (await account.store.rows('collections'))
      .filter((c) => !c.deleted_at)
      .map((c) => ({ id: c.id, name: String(c.name ?? '') }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const preview: SnipPreview = {
      draftId: draft.id,
      png: draft.image.png,
      width: draft.image.width,
      height: draft.image.height,
      sourceTitle: draft.title,
      fields: { caption: draft.caption, collectionId: draft.collectionId, tags: draft.tags },
      collections,
      reopened,
      updatedAt: draft.updatedAt,
    };
    return preview;
  }

  handle(request: SnipRequest): Promise<unknown> {
    switch (request.cmd) {
      case 'snipCapture':
        return this.capture(request);
      case 'snipOpen':
        return this.open(request.draftId);
      case 'snipUpdate':
        return this.update(request.draftId, request.fields);
      case 'snipSave':
        return this.save(request.draftId, request.fields);
      case 'snipCancel':
        return this.cancel(request.draftId);
    }
  }

  /** Release: the region of the visible tab at the page's devicePixelRatio becomes a draft. */
  private async capture(request: Extract<SnipRequest, { cmd: 'snipCapture' }>) {
    const { tabId, windowId, rect } = request;
    if (!validRect(rect)) throw new Error('invalid region');
    const dpr = request.devicePixelRatio > 0 ? request.devicePixelRatio : 1;
    const tab = await browser.tabs.get(tabId);
    if (!tab.active || tab.windowId !== windowId) throw new Error('tab_not_visible');
    const zoom = await browser.tabs.getZoom(tabId).catch(() => 1);
    const dataUrl = await browser.tabs.captureVisibleTab(windowId, {
      format: 'png',
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      scale: captureScale(dpr, zoom),
    });
    const png = new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
    const size = pngSize(png);
    if (!size) throw new Error('capture_not_png');
    const account = await this.account();
    const url = httpUrl(tab.url);
    const draft: SnipDraft = {
      id: uuid7(),
      kind: 'snip',
      account: account.userId,
      url: url ?? '',
      title: url ? tab.title || null : null,
      tabId,
      body: '',
      assets: [await sha256Hex(png)],
      updatedAt: new Date().toISOString(),
      image: { png, ...size, devicePixelRatio: dpr, region: rect },
      caption: '',
      collectionId: await rememberedCollection(account),
      tags: [],
    };
    await this.drafts().put(draft);
    this.deps.log.log('info', 'capture', 'snip_captured', {
      draft: draft.id,
      width: size.width,
      height: size.height,
      dpr,
      zoom,
    });
    return this.preview(account, draft, false);
  }

  /** The preview of an unfinished draft (start() named it). */
  private async open(draftId: string): Promise<SnipPreview> {
    const account = await this.account();
    const draft = await this.drafts().get(draftId);
    if (!isSnipDraft(draft) || draft.account !== account.userId) throw new Error('draft_not_found');
    return this.preview(account, draft, true);
  }

  /** A preview edit. False when the draft is gone (saved or discarded in another tab). */
  private async update(draftId: string, input: SnipFields): Promise<boolean> {
    const draft = await this.drafts().get(draftId);
    if (!isSnipDraft(draft)) return false;
    const fields = cleanFields(input);
    const next: SnipDraft = {
      ...draft,
      ...fields,
      body: fields.caption,
      updatedAt: new Date().toISOString(),
    };
    await this.drafts().put(next);
    return true;
  }

  private async save(draftId: string, input: SnipFields): Promise<SnipSaved> {
    const account = await this.account();
    const draft = await this.drafts().get(draftId);
    if (!isSnipDraft(draft)) {
      // Saved already (in another tab, or the reply was lost).
      if (await account.store.row('items', draftId)) {
        return { itemId: draftId, created: false, signedOut: account.userId === UNASSIGNED };
      }
      throw new Error('draft_not_found');
    }
    const saved = await saveSnip(account, this.drafts(), draft, input);
    this.deps.log.log('info', 'capture', 'snip_saved', {
      item: saved.itemId,
      created: saved.created,
      width: draft.image.width,
      height: draft.image.height,
    });
    this.deps.sync();
    return { ...saved, signedOut: account.userId === UNASSIGNED };
  }

  private async cancel(draftId: string): Promise<true> {
    await this.drafts().delete(draftId);
    this.deps.log.log('info', 'capture', 'snip_cancelled', { draft: draftId });
    return true;
  }
}

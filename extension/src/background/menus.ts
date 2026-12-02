// Context menus (CAP-01, SHOP-01, LIB-02). Items have fixed ids and are created at install and at
// startup (a second create fails and is ignored). Firefox puts two or more items of one context in
// the extension's submenu.
//   Page: Save for later, Save for reading, Save item. Link: Save link for later.
//   Image: Add to image board ▸ (remembered collection or Inbox, recent collections, Choose…) and
//   Save image. Selection: Save selection. Video: Save video (WP-10.60).
// A player that covers its <video> with its own elements (YouTube, X, Instagram) never gets the
// video context: "Save video" is also a page, image and link item, hidden until onShown finds a
// <video> under the element the menu opened on (it needs access to the page: an earlier click's
// activeTab or host permission; without it Firefox gives onShown no target element).
// The recent-collection items are fixed slots; menus.onShown sets their titles and visibility
// from the account before Firefox draws the menu, and keeps the slot-to-collection map.
import type { ShownVideo } from '../acquire/video_capture';
import { locateVideo } from '../acquire/video_routes';
import { READING_MENU_ID, registerReadingMenu } from '../content/reading/save';
import { RECENT_LIMIT, recentCollections, rememberedCollection } from './destination';
import { openPicker, PICKER_MENU_ID, registerPickerMenu } from '../picker/menu';
import { errorFields } from './log';
import type { Background } from './service';

export const SAVE_FOR_LATER_MENU_ID = 'save-for-later';
export const SAVE_ITEM_MENU_ID = 'save-item';
export const SAVE_LINK_MENU_ID = 'save-link';
export const SAVE_SELECTION_MENU_ID = 'save-selection';
export const SAVE_IMAGE_MENU_ID = 'save-image';
/** "Save video" on a <video> (the video context). */
export const SAVE_VIDEO_MENU_ID = 'save-video';
/** "Save video" over a player that covers its <video>: hidden until onShown finds one. */
export const SAVE_VIDEO_OVER_MENU_ID = 'save-video-over';
/** The "Add to image board" submenu. */
export const IMAGE_BOARD_MENU_ID = 'image-board';
/** Its first item: the remembered collection, or Inbox (the WP-1.1 id, kept). */
export const IMAGE_MENU_ID = 'add-to-image-board';
export const IMAGE_BOARD_SLOT_PREFIX = 'image-board-recent-';
export const IMAGE_BOARD_CHOOSE_MENU_ID = 'image-board-choose';
const IMAGE_BOARD_SEPARATOR_ID = 'image-board-separator';
const SLOTS_KEY = 'saver.boardSlots';
const WEB_PAGES = ['http://*/*', 'https://*/*'];

const t = (key: string) => browser.i18n.getMessage(key) || key;
const slotId = (i: number) => `${IMAGE_BOARD_SLOT_PREFIX}${i}`;

function create(props: browser.menus._CreateCreateProperties): void {
  browser.menus.create(
    { documentUrlPatterns: WEB_PAGES, ...props },
    () => void browser.runtime.lastError,
  );
}

export function registerMenus(): void {
  create({ id: SAVE_FOR_LATER_MENU_ID, title: t('menuSaveForLater'), contexts: ['page'] });
  registerReadingMenu();
  registerPickerMenu();
  create({ id: SAVE_ITEM_MENU_ID, title: t('menuSaveItem'), contexts: ['page'] });
  create({ id: SAVE_LINK_MENU_ID, title: t('menuSaveLink'), contexts: ['link'] });
  create({ id: IMAGE_BOARD_MENU_ID, title: t('menuAddToImageBoard'), contexts: ['image'] });
  const child = {
    parentId: IMAGE_BOARD_MENU_ID,
    contexts: ['image'] as browser.menus.ContextType[],
  };
  create({ ...child, id: IMAGE_MENU_ID, title: t('menuInbox') });
  for (let i = 0; i < RECENT_LIMIT; i++) {
    create({ ...child, id: slotId(i), title: t('menuInbox'), visible: false });
  }
  create({ ...child, id: IMAGE_BOARD_SEPARATOR_ID, type: 'separator' });
  create({ ...child, id: IMAGE_BOARD_CHOOSE_MENU_ID, title: t('menuChooseCollection') });
  create({ id: SAVE_IMAGE_MENU_ID, title: t('menuSaveImage'), contexts: ['image'] });
  create({ id: SAVE_SELECTION_MENU_ID, title: t('menuSaveSelection'), contexts: ['selection'] });
  create({ id: SAVE_VIDEO_MENU_ID, title: t('menuSaveVideo'), contexts: ['video'] });
  create({
    id: SAVE_VIDEO_OVER_MENU_ID,
    title: t('menuSaveVideo'),
    contexts: ['page', 'image', 'link'],
    visible: false,
  });
}

/** The collection of each slot, as last shown. Kept in storage too, for an event page restart. */
let slots: string[] | null = null;
let applied: string | null = null;
let shownMenu = 0;
let menuCounter = 0;

/** The collection id of a recent slot when it was clicked; null (Inbox) when it is not known. */
export async function slotCollection(index: number): Promise<string | null> {
  if (!slots) {
    const stored = (await browser.storage.local.get(SLOTS_KEY))[SLOTS_KEY];
    slots = Array.isArray(stored) ? (stored as string[]) : [];
  }
  return slots[index] ?? null;
}

/** Sets the image submenu from the account: remembered (or Inbox) first, then recent ones. */
export async function updateImageBoardMenu(background: Background): Promise<boolean> {
  const account = await (await background.install()).captureTarget();
  const remembered = await rememberedCollection(account);
  const recent = await recentCollections(account, remembered?.id ?? null);
  const state = JSON.stringify([remembered?.name ?? null, recent]);
  slots = recent.map((c) => c.id);
  await browser.storage.local.set({ [SLOTS_KEY]: slots });
  if (state === applied) return false;
  const updates = [
    browser.menus.update(IMAGE_MENU_ID, { title: remembered?.name ?? t('menuInbox') }),
  ];
  for (let i = 0; i < RECENT_LIMIT; i++) {
    const c = recent[i];
    updates.push(
      browser.menus.update(slotId(i), c ? { title: c.name, visible: true } : { visible: false }),
    );
  }
  await Promise.all(updates);
  applied = state;
  return true;
}

/** The video the last onShown found under an overlay; the click reads its URL. */
let shownVideo: ShownVideo | null = null;
/** "Save video" over a player is visible now. */
let videoOverVisible = false;

/** The video under the pointer when the menu opened (for tests and the click). */
export function lastShownVideo(): ShownVideo | null {
  return shownVideo;
}

/**
 * Shows or hides "Save video" over a player. The flag changes before the await, so an onHidden
 * or another onShown that runs meanwhile sees the state this call asked for. True when it changed.
 */
async function setVideoOver(visible: boolean): Promise<boolean> {
  if (videoOverVisible === visible) return false;
  videoOverVisible = visible;
  await browser.menus.update(SAVE_VIDEO_OVER_MENU_ID, { visible });
  return true;
}

/**
 * Shows "Save video" over a player when the element the menu opened on is, holds or covers a
 * <video>, and hides it otherwise. Needs the target element, which Firefox gives onShown only
 * with access to the page.
 */
async function updateVideoMenu(
  info: browser.menus._OnShownInfo,
  tab: browser.tabs.Tab | undefined,
  id: number,
): Promise<void> {
  shownVideo = null;
  const over = ['page', 'image', 'link'].some((c) => info.contexts.includes(c as never));
  // Firefox sets frameId on onShown too (ext-menus.js addMenuEventInfo); the types lack it.
  const frameId = (info as { frameId?: number }).frameId ?? 0;
  const found =
    over &&
    !info.contexts.includes('video') &&
    tab?.id !== undefined &&
    info.targetElementId !== undefined
      ? await locateVideo({ tabId: tab.id, frameId }, info.targetElementId, 'menu')
      : null;
  if (shownMenu !== id) return;
  if (found && tab?.id !== undefined) {
    shownVideo = { tabId: tab.id, frameId, src: found.currentSrc || found.src || null };
  }
  const changed = await setVideoOver(found !== null);
  if (changed && shownMenu === id) await browser.menus.refresh();
}

/** menus.onShown: refreshes the open menu when the image submenu or the video item changed. */
export async function onMenuShown(
  background: Background,
  info: browser.menus._OnShownInfo,
  tab?: browser.tabs.Tab,
): Promise<void> {
  const id = ++menuCounter;
  shownMenu = id;
  const video = updateVideoMenu(info, tab, id).catch((error) => {
    background.log.warn('capture', 'video_menu_failed', errorFields(error));
  });
  if (!info.contexts.includes('image')) return video;
  try {
    if ((await updateImageBoardMenu(background)) && shownMenu === id) await browser.menus.refresh();
  } catch (error) {
    background.log.warn('capture', 'menu_update_failed', errorFields(error));
  }
  await video;
}

/** menus.onHidden: "Save video" over a player hides again (the click keeps shownVideo). */
export function onMenuHidden(): void {
  shownMenu = 0;
  setVideoOver(false).catch(() => undefined);
}

/**
 * The menus.onClicked listener body. It must not await before ImageCapture.onClick or
 * VideoCapture.onClick, which call permissions.request first (Firefox accepts it only in the
 * synchronous part of the listener).
 */
export function onMenuClicked(
  background: Background,
  info: browser.menus.OnClickData,
  tab: browser.tabs.Tab | undefined,
): void {
  if (!tab) return;
  const id = String(info.menuItemId);
  if (id === SAVE_VIDEO_MENU_ID) {
    background.videos.onClick(info, tab);
  } else if (id === SAVE_VIDEO_OVER_MENU_ID) {
    background.videos.onClick(info, tab, shownVideo);
  } else if (id === IMAGE_MENU_ID || id === SAVE_IMAGE_MENU_ID) {
    background.images.onClick(info, tab);
  } else if (id === IMAGE_BOARD_CHOOSE_MENU_ID) {
    background.images.onClick(info, tab, { choose: true });
  } else if (id.startsWith(IMAGE_BOARD_SLOT_PREFIX)) {
    const index = Number(id.slice(IMAGE_BOARD_SLOT_PREFIX.length));
    background.images.onClick(info, tab, { collection: () => slotCollection(index) });
  } else if (id === PICKER_MENU_ID) {
    openPicker(tab).catch((error) => {
      background.log.warn('picker', 'open_failed', errorFields(error));
    });
  } else if (id === READING_MENU_ID) {
    void background.menus.saveForReading(tab);
  } else if (id === SAVE_FOR_LATER_MENU_ID) {
    void background.menus.saveForLater(tab);
  } else if (id === SAVE_ITEM_MENU_ID) {
    void background.menus.saveItem(tab);
  } else if (id === SAVE_LINK_MENU_ID) {
    void background.menus.saveLink(info, tab);
  } else if (id === SAVE_SELECTION_MENU_ID) {
    void background.menus.saveSelection(info, tab);
  }
}

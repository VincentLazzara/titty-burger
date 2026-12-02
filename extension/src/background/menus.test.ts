// vitest:menus_video (WP-10.60): "Save video" in the menus. The video context has its item; a
// page, image or link menu over a player that covers its <video> shows the hidden item once
// onShown found the video under the target element (Firefox gives that element only with access
// to the page), and hides it again when the menu closes. A click reaches VideoCapture.onClick in
// the synchronous part of the listener (its permissions.request needs that), with the URL onShown
// found.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SAVE_VIDEO_MENU_ID,
  SAVE_VIDEO_OVER_MENU_ID,
  lastShownVideo,
  onMenuClicked,
  onMenuHidden,
  onMenuShown,
  registerMenus,
} from './menus';
import type { Background } from './service';

const FILE = 'https://media.example.com/clip.mp4';
const tab = { id: 9, windowId: 1, url: 'https://x.example.com/status/1' } as browser.tabs.Tab;

let created: browser.menus._CreateCreateProperties[];
let updates: [string, object][];
let refreshes: number;
let injected: unknown[];
let found: unknown;

beforeEach(() => {
  created = [];
  updates = [];
  refreshes = 0;
  injected = [];
  found = { currentSrc: FILE, src: null };
  vi.stubGlobal('browser', {
    i18n: { getMessage: (key: string) => key },
    runtime: { lastError: undefined },
    menus: {
      create: (props: browser.menus._CreateCreateProperties) => created.push(props),
      update: async (id: string, props: object) => updates.push([id, props]),
      refresh: async () => {
        refreshes++;
      },
    },
    scripting: {
      executeScript: async (o: unknown) => {
        injected.push(o);
        return [{ result: found }];
      },
    },
  });
});

afterEach(() => {
  onMenuHidden();
  vi.unstubAllGlobals();
});

function background() {
  const order: string[] = [];
  const videos = { onClick: vi.fn(() => order.push('video')) };
  const images = { onClick: vi.fn(() => order.push('image')) };
  const log = { warn: vi.fn() };
  return { bg: { videos, images, log } as unknown as Background, videos, images, order };
}

describe('Save video menu items', () => {
  it('registers the video item and a hidden one for page, image and link menus', () => {
    registerMenus();
    expect(created.find((c) => c.id === SAVE_VIDEO_MENU_ID)).toMatchObject({
      title: 'menuSaveVideo',
      contexts: ['video'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    });
    expect(created.find((c) => c.id === SAVE_VIDEO_OVER_MENU_ID)).toMatchObject({
      title: 'menuSaveVideo',
      contexts: ['page', 'image', 'link'],
      visible: false,
    });
  });

  it('a click reaches VideoCapture before the listener returns', () => {
    const { bg, videos, images } = background();
    const info = { menuItemId: SAVE_VIDEO_MENU_ID, srcUrl: FILE } as browser.menus.OnClickData;
    onMenuClicked(bg, info, tab);
    expect(videos.onClick).toHaveBeenCalledWith(info, tab);
    expect(images.onClick).not.toHaveBeenCalled();
  });

  it('shows the item over a player, and a click there carries the URL onShown found', async () => {
    const { bg, videos } = background();
    const info = {
      menuIds: [],
      contexts: ['page'],
      targetElementId: 77,
      frameId: 0,
    } as unknown as browser.menus._OnShownInfo;
    await onMenuShown(bg, info, tab);
    expect(injected).toHaveLength(1);
    expect(injected[0]).toMatchObject({ target: { tabId: 9, frameIds: [0] }, args: [77, 'menu'] });
    expect(updates).toEqual([[SAVE_VIDEO_OVER_MENU_ID, { visible: true }]]);
    expect(refreshes).toBe(1);
    expect(lastShownVideo()).toEqual({ tabId: 9, frameId: 0, src: FILE });
    // Firefox can hide the menu before the click arrives: the URL stays for the click.
    onMenuHidden();
    expect(updates[1]).toEqual([SAVE_VIDEO_OVER_MENU_ID, { visible: false }]);
    const click = { menuItemId: SAVE_VIDEO_OVER_MENU_ID } as browser.menus.OnClickData;
    onMenuClicked(bg, click, tab);
    expect(videos.onClick).toHaveBeenCalledWith(click, tab, { tabId: 9, frameId: 0, src: FILE });
  });

  it('stays hidden with no video under the element, without page access, and on a <video>', async () => {
    const { bg } = background();
    found = null;
    const over = { menuIds: [], contexts: ['image'], targetElementId: 5 };
    await onMenuShown(bg, over as unknown as browser.menus._OnShownInfo, tab);
    // No access to the page: Firefox gives no target element.
    await onMenuShown(bg, { menuIds: [], contexts: ['link'] } as never, tab);
    // The video context has its own item.
    found = { currentSrc: FILE };
    await onMenuShown(bg, { menuIds: [], contexts: ['video'], targetElementId: 5 } as never, tab);
    expect(updates.filter(([id]) => id === SAVE_VIDEO_OVER_MENU_ID)).toEqual([]);
    expect(injected).toHaveLength(1);
    expect(lastShownVideo()).toBeNull();
  });

  it('hides the item when the menu closes while it is being shown', async () => {
    const { bg } = background();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    (browser.menus as { update: unknown }).update = async (id: string, props: object) => {
      updates.push([id, props]);
      await gate;
    };
    const info = { menuIds: [], contexts: ['page'], targetElementId: 77, frameId: 0 };
    const shown = onMenuShown(bg, info as unknown as browser.menus._OnShownInfo, tab);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The menu closes before menus.update has answered.
    onMenuHidden();
    release();
    await shown;
    expect(updates).toEqual([
      [SAVE_VIDEO_OVER_MENU_ID, { visible: true }],
      [SAVE_VIDEO_OVER_MENU_ID, { visible: false }],
    ]);
  });

  it('hides an item still shown from the last menu when this one has no video', async () => {
    const { bg } = background();
    const info = { menuIds: [], contexts: ['page'], targetElementId: 77, frameId: 0 };
    await onMenuShown(bg, info as unknown as browser.menus._OnShownInfo, tab);
    // No onHidden in between (Firefox did not send it): the next menu has no video.
    found = null;
    await onMenuShown(bg, info as unknown as browser.menus._OnShownInfo, tab);
    expect(updates).toEqual([
      [SAVE_VIDEO_OVER_MENU_ID, { visible: true }],
      [SAVE_VIDEO_OVER_MENU_ID, { visible: false }],
    ]);
    expect(refreshes).toBe(2);
    expect(lastShownVideo()).toBeNull();
  });
});

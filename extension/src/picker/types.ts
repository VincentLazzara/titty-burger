// Messages between the picker page and the event page (WP-2.17). The page sends one pickerSave per
// selected image, so each image gets its own outcome and one failure never blocks the others.
// Retry uses the image save's imageRetry; the screenshot goes through pickerScreenshot, which
// shows the page's tab first (captureVisibleTab takes the visible tab of the window).
import type { HudState } from '../acquire/capture';

/** The page the picker reads, from tabs.get and the scan. */
export interface PickerPage {
  tabId: number;
  windowId: number;
  url: string;
  title: string | null;
}

/** One selected image: its scan token (the element in the page) and the URLs to try. */
export interface PickerImage {
  token: string;
  srcUrl: string;
  urls: string[];
}

export type PickerRequest =
  | {
      cmd: 'pickerSave';
      /** One Save click; images in a batch with the same sha256 are saved once. */
      batch: string;
      page: PickerPage;
      /** null: Inbox. */
      collectionId: string | null;
      image: PickerImage;
    }
  | { cmd: 'pickerScreenshot'; itemId: string };

export type PickerOutcome =
  | { status: 'saved'; itemId: string; screenshot: boolean }
  /** The bytes equal an image saved in the same batch: no second item. */
  | { status: 'duplicate'; sameAs: string }
  | {
      status: 'failed';
      itemId: string;
      deniedHost: string | null;
      canRetry: boolean;
      canScreenshot: boolean;
      screenshotFailed: boolean;
    };

/** The image save's reply (Retry, screenshot) as a picker outcome. */
export function outcomeOf(state: HudState): PickerOutcome {
  if (state.phase === 'saved') {
    return { status: 'saved', itemId: state.itemId, screenshot: state.screenshot === true };
  }
  return {
    status: 'failed',
    itemId: state.itemId,
    deniedHost: state.deniedHost ?? null,
    canRetry: state.canRetry !== false,
    canScreenshot: state.canScreenshot === true,
    screenshotFailed: state.screenshotFailed === true,
  };
}

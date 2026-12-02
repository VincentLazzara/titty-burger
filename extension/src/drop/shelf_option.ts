// "Show a drop target when I drag on a page" (WP-10.61): local to this Firefox profile, default on,
// like "Take a screenshot when I save a page". The options page writes it; the event page, the
// shelf's content script and its frame read it.
export const SHELF_OPTION_KEY = 'dropShelf';

/** True unless the user turned it off; a storage that cannot be read keeps the default. */
export async function readShelfOption(): Promise<boolean> {
  try {
    return (await browser.storage.local.get(SHELF_OPTION_KEY))[SHELF_OPTION_KEY] !== false;
  } catch {
    return true;
  }
}

export async function writeShelfOption(on: boolean): Promise<void> {
  await browser.storage.local.set({ [SHELF_OPTION_KEY]: on });
}

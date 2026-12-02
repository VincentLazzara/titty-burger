// "Take a screenshot when I save a page" (WP-10.12, ADR-0013 §2), default on. It is local to this
// Firefox profile, like the Amazon visits switch: it decides what this browser captures, and it
// applies while signed out too. So it lives in storage.local, not in user_settings. The options
// page writes it; the event page reads it at each page save (link_preview.ts).
export const SCREENSHOT_OPTION_KEY = 'pageScreenshots';

/** True unless the user turned it off; a storage that cannot be read keeps the default. */
export async function readScreenshotOption(): Promise<boolean> {
  try {
    const value = (await browser.storage.local.get(SCREENSHOT_OPTION_KEY))[SCREENSHOT_OPTION_KEY];
    return value !== false;
  } catch {
    return true;
  }
}

export async function writeScreenshotOption(on: boolean): Promise<void> {
  await browser.storage.local.set({ [SCREENSHOT_OPTION_KEY]: on });
}

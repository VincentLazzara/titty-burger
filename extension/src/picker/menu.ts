// "Choose images on this page…" in the page and image menus (CAP-08); on a busy page most of the
// page is images. The click grants activeTab for the tab until it navigates (S2 B9, B12): the
// picker's scan, page fetches and screenshots use it. The picker opens in its own popup window,
// so the page stays the visible tab of its window, which captureVisibleTab needs for "Save a
// screenshot instead".
export const PICKER_MENU_ID = 'choose-images';
export const PICKER_PAGE = 'picker/picker.html';

export function registerPickerMenu(): void {
  browser.menus.create(
    {
      id: PICKER_MENU_ID,
      title: browser.i18n.getMessage('menuChooseImages'),
      contexts: ['page', 'image'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    },
    () => void browser.runtime.lastError,
  );
}

export async function openPicker(tab: browser.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  await browser.windows.create({
    url: browser.runtime.getURL(`${PICKER_PAGE}?tab=${tab.id}`),
    type: 'popup',
    width: 980,
    height: 780,
  });
}

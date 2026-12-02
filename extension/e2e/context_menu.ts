// Firefox's real page context menu in e2e tests: a right-click in the web page (BiDi input works
// there), then the extension's item is activated in the browser window (chrome scope). This is a
// user action, so Firefox grants activeTab and calls menus.onClicked as for a real click.
import type { Browser, Page } from 'puppeteer-core';
import { chromeEvaluate } from './chrome';

/** Firefox's makeWidgetId: the extension id in the ids of its menu items. */
function widgetId(extensionId: string): string {
  return extensionId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

/**
 * Opens the context menu at `at` in `page` and picks the item that the extension created with
 * `menuId`. With two or more items Firefox puts them in a submenu; every closed submenu above the
 * item is opened first. The menu is retried until the item is drawn: menus.refresh() (from the
 * extension's onShown) can replace the items while a submenu opens, and the new item has no frame
 * until layout ("Menu item is hidden" from activateItem). A menu that is still open after a
 * failure is closed, so the next right-click opens a fresh one.
 */
export async function clickContextMenuItem(
  browser: Browser,
  page: Page,
  extensionId: string,
  menuId: string,
  at = { x: 10, y: 10 },
): Promise<void> {
  // A menu left open (an earlier failure) would take the right-click.
  await chromeEvaluate(
    browser,
    `const menu = document.getElementById('contentAreaContextMenu');
     if (menu.state !== 'closed') menu.hidePopup();
     for (let i = 0; i < 50 && menu.state !== 'closed'; i++) {
       await new Promise((resolve) => setTimeout(resolve, 50));
     }
     return true;`,
  );
  await page.bringToFront();
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const itemId = `${widgetId(extensionId)}-menuitem-_${menuId}`;
  await chromeEvaluate(
    browser,
    `const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
     const menu = document.getElementById('contentAreaContextMenu');
     const id = ${JSON.stringify(itemId)};
     // The submenus between the context menu and the item, outermost first.
     const chain = (item) => {
       const popups = [];
       for (let p = item.parentNode; p && p !== menu; p = p.parentNode?.parentNode) {
         popups.unshift(p);
       }
       return popups;
     };
     const deadline = Date.now() + 10000;
     let last = 'the context menu did not open';
     while (Date.now() < deadline) {
       const found = document.getElementById(id);
       if (menu.state !== 'open' || !found) {
         await wait(100);
         continue;
       }
       for (const popup of chain(found)) {
         if (popup.state !== 'open' && popup.state !== 'showing') popup.parentNode.openMenu(true);
         for (let i = 0; i < 50 && popup.state !== 'open'; i++) await wait(100);
       }
       // menus.refresh() can draw the items again: take the element that is there now, once its
       // popup is open and it has a box (a frame).
       const item = document.getElementById(id);
       const shown =
         item &&
         !item.hidden &&
         !item.disabled &&
         item.parentNode.state === 'open' &&
         item.getBoundingClientRect().height > 0;
       if (!shown) {
         last = 'the item ' + id + ' is not shown';
         await wait(100);
         continue;
       }
       try {
         item.parentNode.activateItem(item);
         return true;
       } catch (error) {
         last = String(error);
         await wait(100);
       }
     }
     menu.hidePopup();
     throw new Error('the context menu item ' + id + ' could not be picked: ' + last);`,
  );
}

/** Grants a host permission as if the user allowed it (the popup and hover-save paths). */
export function grantOrigins(browser: Browser, extensionId: string, origins: string[]) {
  return chromeEvaluate(
    browser,
    `const { ExtensionPermissions } = ChromeUtils.importESModule(
       'resource://gre/modules/ExtensionPermissions.sys.mjs');
     const policy = WebExtensionPolicy.getByID(${JSON.stringify(extensionId)});
     await ExtensionPermissions.add(${JSON.stringify(extensionId)},
       { permissions: [], origins: ${JSON.stringify(origins)} }, policy.extension);
     return true;`,
  );
}

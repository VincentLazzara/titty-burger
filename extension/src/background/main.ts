// The event page (background.scripts). Listeners are registered synchronously at the top level,
// so Firefox can wake the page for them after it was suspended.
import { isHoverRequest } from '../content/hover/save';
import { isVisitRequest } from './amazon_visits';
import { SHELF_OPTION_KEY } from './drop_shelf';
import { isFrameDrop, isShelfRequest } from './drops';
import { SNIP_COMMAND } from '../content/snip/service';
import { openQuickNote, QUICK_NOTE_COMMAND } from '../panel/command';
import { errorFields } from './log';
import { onMenuClicked, onMenuHidden, onMenuShown, registerMenus } from './menus';
import { isChangedEvent, type Request } from './messages';
import { Background } from './service';

const background = new Background();

self.addEventListener('error', (event) => {
  background.log.error('background', 'uncaught', errorFields(event.error));
});
self.addEventListener('unhandledrejection', (event) => {
  background.log.error('background', 'unhandled_rejection', errorFields(event.reason));
});

// shelfFrameDrop is for the shelf frame (shelf/shelf.ts); the event page leaves it to that frame.
browser.runtime.onMessage.addListener((message: unknown, sender) =>
  isChangedEvent(message) || isFrameDrop(message)
    ? undefined
    : isHoverRequest(message)
      ? background.hover.handle(message, sender)
      : isVisitRequest(message)
        ? background.visits.handle(message, sender)
        : isShelfRequest(message)
          ? background.drops.handleShelf(message, sender)
          : background.handle(message as Request),
);
// Hover-save runs only where Firefox gave access (content/hover/save.ts).
browser.permissions.onAdded.addListener(() => {
  void background.hover.update();
  void background.visits.update();
  void background.shelf.update();
});
browser.permissions.onRemoved.addListener(() => {
  void background.hover.update();
  void background.visits.update();
  void background.shelf.update();
});
// A closed tab's shelf tokens and drag are forgotten (drops.ts).
browser.tabs.onRemoved.addListener((tabId) => void background.drops.tabRemoved(tabId));
// The drop shelf runs where Firefox gave access, unless its option is off (drop_shelf.ts).
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && SHELF_OPTION_KEY in changes) void background.shelf.update();
});
browser.alarms.onAlarm.addListener((alarm) => void background.onAlarm(alarm.name));
browser.runtime.onInstalled.addListener((details) => {
  registerMenus();
  void background.onInstalled(details.reason);
});
browser.runtime.onStartup.addListener(() => {
  registerMenus();
  void background.sync();
});
// No await before onMenuClicked: the image and video items call permissions.request first.
browser.menus.onClicked.addListener((info, tab) => onMenuClicked(background, info, tab));
// The image submenu's remembered and recent collections are set before the menu is drawn, and
// "Save video" shows over a player that covers its <video>.
browser.menus.onShown.addListener((info, tab) => void onMenuShown(background, info, tab));
browser.menus.onHidden.addListener(() => onMenuHidden());
// Back online: push and upload what was saved offline.
self.addEventListener('online', () => void background.sync());
browser.commands.onCommand.addListener((command, tab) => {
  // openQuickNote calls sidebarAction.open() before it returns: it needs this user action.
  if (command === QUICK_NOTE_COMMAND) {
    openQuickNote(tab).catch((error) => {
      background.log.warn('panel', 'open_failed', errorFields(error));
    });
  } else if (command === SNIP_COMMAND) {
    background.snips.start(tab).catch((error) => {
      background.log.warn('capture', 'snip_failed', errorFields(error));
    });
  }
});

void background.start();

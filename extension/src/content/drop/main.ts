// Content script for the in-page drop shelf, built as content/drop.js (WP-10.61). The event page
// registers it on the sites the extension has access to (background/drop_shelf.ts) and injects it
// into open tabs of a site just granted. A second run in the same page keeps the first controller,
// and wakes it if the event page had refused it (the access may be back).
import { readShelfOption, SHELF_OPTION_KEY } from '../../drop/shelf_option';
import { uuid7 } from '../../sync/hlc';
import { DropShelfController } from './shelf';

const scope = globalThis as unknown as { saverDropShelf?: DropShelfController };
if (scope.saverDropShelf) {
  scope.saverDropShelf.revive();
} else if (window.top === window) {
  const controller = new DropShelfController(document, window, {
    send: (message) => browser.runtime.sendMessage(message),
    newId: uuid7,
    frameUrl: browser.runtime.getURL('shelf/shelf.html'),
    label: browser.i18n.getMessage('shelfLabel'),
    optionOn: readShelfOption,
    onOption: (listener) =>
      browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && SHELF_OPTION_KEY in changes) {
          listener(changes[SHELF_OPTION_KEY].newValue !== false);
        }
      }),
    onMessage: (listener) =>
      browser.runtime.onMessage.addListener((message: unknown) => {
        listener(message);
        return undefined;
      }),
  });
  scope.saverDropShelf = controller;
  void controller.start();
}

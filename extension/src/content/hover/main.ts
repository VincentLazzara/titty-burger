// Content script for hover-save, built as content/hover.js. The event page registers it for the
// sites where hover-save is on (save.ts) and injects it into open tabs of a site just turned on.
// A second run in the same page keeps the first controller.
import { uuid7 } from '../../sync/hlc';
import { HoverController } from './hover';
import { HOVER_CONFIG_KEY } from './rules';

const scope = globalThis as unknown as { saverHover?: HoverController };
if (!scope.saverHover) {
  const controller = new HoverController(document, window, {
    t: (key, ...substitutions) => browser.i18n.getMessage(key, substitutions) || key,
    send: (message) => browser.runtime.sendMessage(message),
    readConfig: async () => (await browser.storage.local.get(HOVER_CONFIG_KEY))[HOVER_CONFIG_KEY],
    onConfig: (listener) =>
      browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && HOVER_CONFIG_KEY in changes) {
          listener(changes[HOVER_CONFIG_KEY].newValue);
        }
      }),
    newId: uuid7,
  });
  scope.saverHover = controller;
  void controller.start();
}

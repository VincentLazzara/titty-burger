// Content script for the in-page region snip, built as content/snip.js. The event page injects it
// into the top frame, then calls saverSnip.start() (content/snip/service.ts). A second injection
// keeps the first instance.
import { SnipUi } from './ui';

const scope = globalThis as unknown as { saverSnip?: SnipUi };
scope.saverSnip ??= new SnipUi(document, {
  t: (key, ...substitutions) => browser.i18n.getMessage(key, substitutions) || key,
  send: (message) => browser.runtime.sendMessage(message),
});

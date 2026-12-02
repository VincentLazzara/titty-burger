// Content script for the image-save HUD, built as content/hud.js. The event page injects it into
// the top frame, then calls saverHud.show(state) (acquire/capture.ts). A second injection keeps
// the first instance.
import { Hud } from './hud';

const scope = globalThis as unknown as { saverHud?: Hud };
scope.saverHud ??= new Hud(document, {
  t: (key, ...substitutions) => browser.i18n.getMessage(key, substitutions) || key,
  send: <T>(message: Record<string, unknown>) => browser.runtime.sendMessage(message) as Promise<T>,
});

// Content script for "Save for reading", built as content/reading.js. The event page injects it
// with scripting.executeScript, then calls saverReading.capture() in the same content-script
// scope (save.ts). It only reads the page.
import { captureReading } from './snapshot';

(globalThis as unknown as { saverReading: unknown }).saverReading = {
  capture: () => captureReading(document),
};

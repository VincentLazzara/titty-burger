// content/amazon-visit.js (WP-4.7): registered by background/amazon_visits.ts while the switch is on.
// It sends the parsed price of the open product page, not the page; the event page keeps it only
// for a saved item. A robot check or a page that is not a product sends nothing.
import { parseAmazon } from '../../adapters/amazon';
import type { ListingResult } from '../../adapters/listing';

function sendPrice(): void {
  let result: ListingResult;
  try {
    result = parseAmazon(document, location.href);
  } catch {
    return;
  }
  if (result.price) {
    browser.runtime.sendMessage({ cmd: 'amazonVisit', result }).catch(() => undefined);
  }
}

const scope = globalThis as unknown as { saverAmazonVisit?: boolean };
if (!scope.saverAmazonVisit) {
  scope.saverAmazonVisit = true;
  sendPrice();
}

// "Record prices when I visit saved Amazon items" (WP-4.7, 05 "Amazon and Keepa", SHOP-06). Amazon has
// no unattended check, so a price after the save comes from the user's own visits. The switch is
// local to this Firefox profile (it goes with the Amazon site access that only this profile has),
// so it lives in storage.local, not in user_settings. While it is on and access is given, the
// content script content/amazon-visit.js runs on Amazon product pages, parses the open page and
// sends the result here. A page of a saved item becomes a `visit` report on its product_details
// row; other pages are dropped. The server keeps the observation and sets seen_price.
import { amazonStore, asinFromUrl, STORES } from '../adapters/amazon';
import type { ListingResult } from '../adapters/listing';
import { validateListing } from '../adapters/validate';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import type { Install } from '../sync/install';
import { errorFields, type Logger } from './log';

export const VISITS_KEY = 'amazonVisits';
export const VISIT_LOG_KEY = 'amazonVisitLog';
export const VISIT_SCRIPT_ID = 'saver-amazon-visit';
const VISIT_SCRIPT = '/content/amazon-visit.js';
/** A reload within this time with the same price is not a new observation. */
export const REPEAT_MS = 60 * 60 * 1000;
const LOG_KEEP_MS = 24 * 60 * 60 * 1000;

/** The access the switch asks for: the Amazon stores the adapter reads. */
export const AMAZON_ORIGINS: readonly string[] = Object.keys(STORES).map((d) => `https://*.${d}/*`);
/** Product pages only (the adapter's `accepts`), so search and cart pages run no script. */
export const PRODUCT_MATCHES: readonly string[] = Object.keys(STORES).flatMap((d) =>
  ['/dp/*', '/*/dp/*', '/gp/product/*', '/gp/aw/d/*'].map((p) => `https://*.${d}${p}`),
);

export type VisitRequest =
  | { cmd: 'amazonVisit'; result: ListingResult }
  | { cmd: 'amazonVisitsGet' }
  | { cmd: 'amazonVisitsSet'; on: boolean };

const COMMANDS = new Set(['amazonVisit', 'amazonVisitsGet', 'amazonVisitsSet']);

export function isVisitRequest(message: unknown): message is VisitRequest {
  const cmd = (message as { cmd?: unknown } | null)?.cmd;
  return typeof cmd === 'string' && COMMANDS.has(cmd);
}

/** What the options page shows: the switch, and whether Firefox gave the access. */
export interface VisitsState {
  on: boolean;
  granted: boolean;
}

type Seen = { at: number; amount: number; currency: string | null };
export type VisitLog = Record<string, Seen>;

/** The browser calls this module makes; tests pass their own. */
export interface VisitApi {
  extensionId(): string;
  granted(origins: readonly string[]): Promise<boolean>;
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  /** Registers the content script for `matches`, or removes it for null. */
  register(matches: readonly string[] | null): Promise<void>;
}

export interface VisitDeps {
  install(): Promise<Install>;
  log: Logger;
  sync(): void;
  now?: () => number;
  api?: VisitApi;
}

export const browserVisitApi: VisitApi = {
  extensionId: () => browser.runtime.id,
  granted: (origins) => browser.permissions.contains({ origins: [...origins] }).catch(() => false),
  read: async (key) => (await browser.storage.local.get(key))[key],
  write: (key, value) => browser.storage.local.set({ [key]: value }),
  async register(matches) {
    const ids = [VISIT_SCRIPT_ID];
    const existing = await browser.scripting.getRegisteredContentScripts({ ids });
    if (!matches) {
      if (existing.length) await browser.scripting.unregisterContentScripts({ ids });
      return;
    }
    const script = {
      id: VISIT_SCRIPT_ID,
      js: [VISIT_SCRIPT],
      matches: [...matches],
      runAt: 'document_idle' as const,
      allFrames: false,
      persistAcrossSessions: true,
    };
    if (!existing.length) await browser.scripting.registerContentScripts([script]);
    else if (JSON.stringify(existing[0].matches) !== JSON.stringify(script.matches))
      await browser.scripting.updateContentScripts([script]);
  },
};

/** The `observation` of a visit report (02 op report): the price only, as the page shows it. */
export function visitObservation(
  result: ListingResult,
  observedAt: string,
  id: string = uuid7(),
): Record<string, unknown> | null {
  if (!result.price) return null;
  const fields: Record<string, unknown> = { price: result.price.amount };
  if (result.price.currency) fields.currency = result.price.currency;
  return {
    id,
    observed_at: observedAt,
    kind: 'visit',
    status: 'ok',
    source: result.source,
    fields,
  };
}

/** False for a reload within REPEAT_MS that shows the same price. */
export function isNewVisit(last: Seen | undefined, result: ListingResult, nowMs: number): boolean {
  const price = result.price;
  if (!price) return false;
  if (!last || nowMs - last.at >= REPEAT_MS) return true;
  return last.amount !== price.amount || last.currency !== price.currency;
}

/** Live saved items whose product_details row is this Amazon product. */
export async function savedItems(account: Account, asin: string): Promise<string[]> {
  const out: string[] = [];
  for (const row of await account.store.rows('product_details')) {
    if (row.site !== 'amazon' || String(row.listing_id ?? '').toUpperCase() !== asin) continue;
    if (row.deleted_at) continue;
    const item = await account.store.row('items', row.id);
    if (item && !item.deleted_at && !item.purged_at) out.push(row.id);
  }
  return out;
}

type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

export class AmazonVisits {
  private readonly api: VisitApi;
  private readonly now: () => number;

  constructor(private readonly deps: VisitDeps) {
    this.api = deps.api ?? browserVisitApi;
    this.now = deps.now ?? Date.now;
  }

  async state(): Promise<VisitsState> {
    return {
      on: (await this.api.read(VISITS_KEY)) === true,
      granted: await this.api.granted(AMAZON_ORIGINS),
    };
  }

  /** The content script runs only while the switch is on and the access is given. */
  async update(): Promise<void> {
    try {
      const s = await this.state();
      await this.api.register(s.on && s.granted ? PRODUCT_MATCHES : null);
    } catch (error) {
      this.deps.log.log('warn', 'visit', 'register_failed', errorFields(error));
    }
  }

  async handle(request: VisitRequest, sender: browser.runtime.MessageSender): Promise<Reply> {
    try {
      return { ok: true, value: await this.dispatch(request, sender) };
    } catch (error) {
      this.deps.log.log('warn', 'visit', 'request_failed', {
        cmd: request.cmd,
        ...errorFields(error),
      });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async dispatch(request: VisitRequest, sender: browser.runtime.MessageSender) {
    if (sender.id !== this.api.extensionId()) throw new Error('not_this_extension');
    switch (request.cmd) {
      case 'amazonVisitsGet':
        return this.state();
      case 'amazonVisitsSet':
        await this.api.write(VISITS_KEY, request.on === true);
        await this.update();
        return this.state();
      case 'amazonVisit':
        return this.visit(request.result, sender);
    }
  }

  /** Reports the price of a saved item's page. Returns the number of reports queued. */
  async visit(result: ListingResult, sender: browser.runtime.MessageSender): Promise<number> {
    const url = sender.url ?? '';
    if (sender.tab?.id === undefined || sender.frameId !== 0 || !amazonStore(url))
      throw new Error('not_a_page');
    let asin = asinFromUrl(new URL(url));
    const s = await this.state();
    if (!s.on || !s.granted) return 0;
    if (validateListing(result).length || result.site !== 'amazon' || result.kind !== 'product')
      throw new Error('invalid_result');
    asin ??= result.listing_id?.toUpperCase() ?? null;
    const account = (await this.deps.install()).active;
    if (!asin || !account || !result.price) return 0;

    const now = this.now();
    const log = ((await this.api.read(VISIT_LOG_KEY)) as VisitLog | undefined) ?? {};
    let queued = 0;
    for (const itemId of await savedItems(account, asin)) {
      if (!isNewVisit(log[itemId], result, now)) continue;
      const observation = visitObservation(result, new Date(now).toISOString());
      if (!observation) continue;
      await account.report('product_details', itemId, observation);
      log[itemId] = { at: now, amount: result.price.amount, currency: result.price.currency };
      queued++;
    }
    if (queued) {
      for (const [id, seen] of Object.entries(log)) if (now - seen.at > LOG_KEEP_MS) delete log[id];
      await this.api.write(VISIT_LOG_KEY, log);
      this.deps.log.log('info', 'visit', 'price_recorded', { items: queued });
      this.deps.sync();
    }
    return queued;
  }
}

// Unattended listing refresh in the event page (docs/dev-plan/05 Runners and Cadence, WP-3.3). On the
// refresh alarm the runner picks the auction items that are due on this device, claims them on the server
// (refresh_claim leases), reads each one through its site adapter's refresh with the event page's fetch
// (the site's own cookies, no header changes) and queues one `report` op per item. The server stores the
// values and computes next_refresh_at; this device adds up to 10% jitter and pauses a site for 24 h after
// `blocked` or `challenge`. The pure functions below hold the rules; vitest:refresh_engine tests them.
import {
  AdapterError,
  SITE_ADAPTERS,
  match,
  refresh as adapterRefresh,
  type FetchResponse,
  type Fetcher,
  type ListingResult,
} from '../adapters';
import { errorFields, type Logger } from './log';

export const REFRESH_ALARM = 'saver-refresh';
/** 05: after `blocked` or `challenge`, unattended checks of that site pause 24 h on this device. */
export const PAUSE_MS = 24 * 60 * 60 * 1000;
/** 05: clients add up to 10% jitter to the server's next_refresh_at. */
export const JITTER_SHARE = 0.1;
const LEASE_SECONDS = 120;
const CLAIM_LIMIT = 20;
const HOUR_MS = 60 * 60 * 1000;

type Row = Record<string, unknown> & { id: string };
type Json = Record<string, unknown>;

// -- cadence (tools/fixtures/refresh-cadence-cases.json; the server's app_private.refresh_cadence) --

export interface Cadence {
  intervalSeconds: number | null;
  nextMs: number | null;
}

const ms = (iso: unknown): number | null => {
  if (typeof iso !== 'string') return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

export function cadence(
  kind: string | null,
  status: string | null,
  startsAt: string | null,
  endsAt: string | null,
  nowMs: number,
): Cadence {
  const stop = { intervalSeconds: null, nextMs: null };
  if (status === 'closed') return stop;
  const at = (seconds: number, next: number) => ({ intervalSeconds: seconds, nextMs: next });
  if (kind === 'live') {
    const starts = ms(startsAt);
    if (starts === null) return at(86400, nowMs + 24 * HOUR_MS);
    if (nowMs < starts - 24 * HOUR_MS)
      return at(86400, Math.min(nowMs + 24 * HOUR_MS, starts - 24 * HOUR_MS));
    if (nowMs < starts + 24 * HOUR_MS) return at(3600, nowMs + HOUR_MS);
    return stop;
  }
  const ends = ms(endsAt);
  if (ends === null) return at(21600, nowMs + 6 * HOUR_MS);
  const left = ends - nowMs;
  if (left > 24 * HOUR_MS) return at(21600, Math.min(nowMs + 6 * HOUR_MS, ends - 24 * HOUR_MS));
  if (left > HOUR_MS) return at(3600, Math.min(nowMs + HOUR_MS, ends - HOUR_MS));
  if (left > 10 * 60_000) return at(300, Math.min(nowMs + 5 * 60_000, ends - 10 * 60_000));
  if (left > -30 * 60_000) return at(60, nowMs + 60_000);
  return stop;
}

/** 05: the effective value is the user's override, else the observed value. */
export function effective(row: Row): {
  kind: string | null;
  status: string | null;
  starts_at: string | null;
  ends_at: string | null;
} {
  const o = (row.user_overrides as Json | null | undefined) ?? {};
  const pick = (key: string, observed: unknown) =>
    (o[key] as string | undefined) ?? (observed as string | null | undefined) ?? null;
  return {
    kind: pick('kind', row.kind),
    status: pick('status', row.observed_status),
    starts_at: pick('starts_at', row.observed_starts_at),
    ends_at: pick('ends_at', row.observed_ends_at),
  };
}

export function jitterMs(intervalSeconds: number | null, random: () => number): number {
  return intervalSeconds ? Math.floor(random() * JITTER_SHARE * intervalSeconds * 1000) : 0;
}

/** This device's check time for an item: the server's next_refresh_at plus jitter, kept per value. */
export interface ScheduleEntry {
  next_refresh_at: string;
  due_ms: number;
}
export type Schedule = Record<string, ScheduleEntry>;
/** Site id -> time (ms) until which this device does not check the site. */
export type Pauses = Record<string, number>;

export function dueMs(
  row: Row,
  entry: ScheduleEntry | undefined,
  nowMs: number,
  random: () => number,
): ScheduleEntry | null {
  const next = row.next_refresh_at;
  const nextMs = ms(next);
  if (nextMs === null) return null;
  if (entry && entry.next_refresh_at === next) return entry;
  const e = effective(row);
  const interval = cadence(e.kind, e.status, e.starts_at, e.ends_at, nowMs).intervalSeconds;
  return { next_refresh_at: next as string, due_ms: nextMs + jitterMs(interval, random) };
}

/**
 * 05 and the WP-3.3 design notes: a runner skips items with refresh off and items whose capability
 * does not allow it. The extension runs only `unattended` items, never `open_page_only` or
 * `visit_only` ones.
 */
export function refreshable(row: Row, item: Row | null): boolean {
  return (
    row.refresh_enabled !== false &&
    row.refresh_capability === 'unattended' &&
    item !== null &&
    !item.deleted_at &&
    !item.purged_at &&
    typeof item.source_url === 'string'
  );
}

export function paused(pauses: Pauses, site: string, nowMs: number): boolean {
  return (pauses[site] ?? 0) > nowMs;
}

/** 05: every minute while anything is due within the hour, otherwise hourly. */
export function alarmPeriodMinutes(dueTimes: number[], nowMs: number): number {
  return dueTimes.some((t) => t <= nowMs + HOUR_MS) ? 1 : 60;
}

/** Host permission patterns for a site's registrable domains. */
export function siteOrigins(site: string, host?: string): string[] {
  const adapter = SITE_ADAPTERS.find((a) => a.id === site);
  const domains = adapter?.domains ?? [];
  // A house's own domain that the site claims by path (BidWrangler): that host's permission.
  if (host && !domains.some((d) => host === d || host.endsWith(`.${d}`))) return [`*://${host}/*`];
  return domains.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);
}

// -- observations (02 op report) -------------------------------------------------------------

export interface Observation extends Json {
  id: string;
  observed_at: string;
  kind: 'refresh';
  status: 'ok' | 'blocked' | 'challenge' | 'failed';
  source: string;
  error?: string;
  fields?: Json;
  lease_token?: string;
}

/**
 * A successful read: only the values the page gave go in `fields`, so a missing value keeps the
 * last known one on the server (a closed HiBid lot may hide its results). A page with no bid, time
 * or status is a failed check (`no_values`), never a fresh one.
 */
export function observationFromResult(
  result: ListingResult,
  id: string,
  observedAt: string,
): Observation {
  const a = result.auction;
  const fields: Json = {};
  if (a) {
    if (a.current_bid) fields.current_bid = a.current_bid.amount;
    if (a.starting_bid) fields.starting_bid = a.starting_bid.amount;
    if (a.bid_count !== null) fields.bid_count = a.bid_count;
    if (a.starts_at) fields.starts_at = a.starts_at;
    if (a.ends_at) fields.ends_at = a.ends_at;
    if (a.starts_at || a.ends_at) fields.tz_assumed = a.tz_assumed;
    if (a.status) fields.status = a.status;
    const currency = a.current_bid?.currency ?? a.starting_bid?.currency;
    if (currency) fields.currency = currency;
  }
  const base = { id, observed_at: observedAt, kind: 'refresh' as const, source: result.source };
  const usable = ['current_bid', 'starting_bid', 'bid_count', 'ends_at', 'starts_at', 'status'];
  if (!usable.some((k) => k in fields)) return { ...base, status: 'failed', error: 'no_values' };
  return { ...base, status: 'ok', fields };
}

/** An adapter failure: `blocked` and `challenge` keep their code; the rest is a failed check. */
export function observationFromError(
  error: unknown,
  id: string,
  observedAt: string,
  source: string,
): Observation {
  const base = { id, observed_at: observedAt, kind: 'refresh' as const, source };
  if (error instanceof AdapterError) {
    if (error.code === 'blocked' || error.code === 'challenge')
      return { ...base, status: error.code, error: error.code };
    const code = error.code === 'http' && error.status ? `http_${error.status}` : error.code;
    return { ...base, status: 'failed', error: code };
  }
  return { ...base, status: 'failed', error: 'network' };
}

// -- the runner --------------------------------------------------------------------------------

/** What the runner needs from the account (sync/engine.ts Account). */
export interface RefreshAccount {
  readonly userId: string;
  readonly store: {
    row(entity: string, id: string): Promise<Row | null>;
    rows(entity: string): Promise<Row[]>;
    get<T>(key: string, fallback: T): Promise<T>;
    put(key: string, value: unknown): Promise<void>;
  };
  claimRefresh(p: Json): Promise<Json>;
  report(entity: 'auction_details', id: string, observation: Json): Promise<void>;
}

export interface RefreshDeps {
  account: RefreshAccount;
  /** The event page's fetch. The runner adds `credentials: 'include'` (05: the site's cookie jar). */
  fetch: (url: string, init: RequestInit) => Promise<FetchResponse>;
  /** browser.permissions.contains for these origins. */
  hasOrigins: (origins: string[]) => Promise<boolean>;
  now: () => number;
  random: () => number;
  uuid: () => string;
  /** Debug builds and tests: loopback fixture hosts mapped to a site (adapters/index.ts). */
  aliases?: Record<string, string>;
  log?: Logger;
}

export interface RefreshRun {
  /** Items reported, by status. */
  reported: Record<string, number>;
  /** The alarm period to use next. */
  periodMinutes: number;
}

interface Candidate {
  row: Row;
  site: string;
  entry: ScheduleEntry;
}

/** Items this device may check, with their check times; the schedule is updated in place. */
async function candidates(deps: RefreshDeps, schedule: Schedule, pauses: Pauses) {
  const { account } = deps;
  const now = deps.now();
  const out: Candidate[] = [];
  const allowed = new Map<string, boolean>();
  for (const row of await account.store.rows('auction_details')) {
    const item = await account.store.row('items', row.id);
    if (!refreshable(row, item)) continue;
    const site = match(item!.source_url as string, { aliases: deps.aliases });
    if (!site || paused(pauses, site, now)) continue;
    const url = new URL(item!.source_url as string);
    const aliased = Object.keys(deps.aliases ?? {}).includes(url.host);
    const origins = siteOrigins(site, url.hostname);
    const key = origins.join(' ');
    if (!allowed.has(key)) allowed.set(key, aliased || (await deps.hasOrigins(origins)));
    if (!allowed.get(key)) continue;
    const entry = dueMs(row, schedule[row.id], now, deps.random);
    if (!entry) continue;
    schedule[row.id] = entry;
    out.push({ row, site, entry });
  }
  return out;
}

/**
 * One alarm: claim the due items, read each one, queue its report. The caller pushes afterwards
 * (Background.sync). With refresh off for the account nothing runs.
 */
export async function runRefresh(deps: RefreshDeps): Promise<RefreshRun> {
  const { account } = deps;
  const settings = await account.store.row('user_settings', account.userId);
  const reported: Record<string, number> = {};
  if (settings?.refresh_enabled === false) return { reported, periodMinutes: 60 };
  const schedule = await account.store.get<Schedule>('refresh_schedule', {});
  const pauses = await account.store.get<Pauses>('refresh_pauses', {});
  const now = deps.now();
  const list = await candidates(deps, schedule, pauses);
  const due = list.filter((c) => c.entry.due_ms <= now);
  if (due.length) {
    const claim = await account.claimRefresh({
      item_ids: due.map((c) => c.row.id),
      ttl_seconds: LEASE_SECONDS,
      limit: CLAIM_LIMIT,
    });
    const fetcher: Fetcher = (url, init) =>
      deps.fetch(url, { ...init, credentials: 'include' } as RequestInit);
    for (const leased of (claim.items as Json[] | undefined) ?? []) {
      const c = due.find((d) => d.row.id === leased.item_id);
      if (!c || paused(pauses, c.site, deps.now())) continue;
      const observedAt = new Date(deps.now()).toISOString();
      let observation: Observation;
      try {
        const result = await adapterRefresh(leased.url as string, fetcher, {
          now: new Date(observedAt),
          aliases: deps.aliases,
        });
        observation = observationFromResult(result, deps.uuid(), observedAt);
      } catch (error) {
        observation = observationFromError(error, deps.uuid(), observedAt, `adapter:${c.site}`);
      }
      observation.lease_token = leased.lease_token as string;
      await account.report('auction_details', c.row.id, observation);
      reported[observation.status] = (reported[observation.status] ?? 0) + 1;
      if (observation.status === 'blocked' || observation.status === 'challenge') {
        pauses[c.site] = deps.now() + PAUSE_MS;
      }
      // Until the pull brings the server's next_refresh_at, wait one interval here.
      const e = effective(c.row);
      const interval = cadence(
        e.kind,
        e.status,
        e.starts_at,
        e.ends_at,
        deps.now(),
      ).intervalSeconds;
      schedule[c.row.id] = { ...c.entry, due_ms: deps.now() + (interval ?? 3600) * 1000 };
      deps.log?.log('info', 'refresh', 'checked', {
        item: c.row.id,
        site: c.site,
        status: observation.status,
        error: observation.error ?? null,
      });
    }
  }
  for (const id of Object.keys(schedule)) {
    if (!list.some((c) => c.row.id === id)) delete schedule[id];
  }
  await account.store.put('refresh_schedule', schedule);
  await account.store.put('refresh_pauses', pauses);
  const times = list
    .filter((c) => !paused(pauses, c.site, deps.now()))
    .map((c) => schedule[c.row.id].due_ms);
  return { reported, periodMinutes: alarmPeriodMinutes(times, deps.now()) };
}

/** The alarm period without a check, after a pull changed the items (Background.sync). */
export async function plannedPeriod(deps: RefreshDeps): Promise<number> {
  const settings = await deps.account.store.row('user_settings', deps.account.userId);
  if (settings?.refresh_enabled === false) return 60;
  const schedule = await deps.account.store.get<Schedule>('refresh_schedule', {});
  const pauses = await deps.account.store.get<Pauses>('refresh_pauses', {});
  const list = await candidates(deps, schedule, pauses);
  await deps.account.store.put('refresh_schedule', schedule);
  return alarmPeriodMinutes(
    list.map((c) => c.entry.due_ms),
    deps.now(),
  );
}

// -- the alarm (Background in service.ts) -----------------------------------------------------

/** Account methods the alarm uses beyond RefreshAccount. */
type AlarmAccount = RefreshAccount & { sessionState(): Promise<string> };

/**
 * The refresh alarm of the event page: created at start, run on each firing for the active
 * account, and set to 1 or 60 minutes after each run and after each sync.
 */
export class RefreshAlarm {
  /** A firing while a run is in progress does nothing, so no item is read twice. */
  private running = false;

  constructor(
    private readonly log: Logger,
    private readonly aliases?: Record<string, string>,
  ) {}

  async ensure(): Promise<void> {
    if (!(await browser.alarms.get(REFRESH_ALARM))) {
      browser.alarms.create(REFRESH_ALARM, { periodInMinutes: 1 });
    }
  }

  private deps(account: RefreshAccount): RefreshDeps {
    return {
      account,
      fetch: (url, init) => fetch(url, init),
      hasOrigins: (origins) => browser.permissions.contains({ origins }),
      now: () => Date.now(),
      random: () => Math.random(),
      uuid: () => crypto.randomUUID(),
      aliases: this.aliases,
      log: this.log,
    };
  }

  /** One firing: check the due items, then push the reports with `sync`. */
  async run(account: AlarmAccount | null, sync: () => Promise<void>): Promise<void> {
    if (this.running || !account || !navigator.onLine) return;
    if ((await account.sessionState()) !== 'valid') return;
    this.running = true;
    try {
      const run = await runRefresh(this.deps(account));
      if (Object.keys(run.reported).length) {
        this.log.log('info', 'refresh', 'run', run.reported);
        await sync();
      }
      await this.setPeriod(run.periodMinutes);
    } catch (error) {
      this.log.log('warn', 'refresh', 'run_failed', errorFields(error));
    } finally {
      this.running = false;
    }
  }

  /** After a pull: an item that became due within the hour switches the alarm to every minute. */
  async plan(account: RefreshAccount | null): Promise<void> {
    if (!account) return;
    await this.setPeriod(await plannedPeriod(this.deps(account)).catch(() => 60));
  }

  private async setPeriod(minutes: number): Promise<void> {
    const alarm = await browser.alarms.get(REFRESH_ALARM);
    if (alarm?.periodInMinutes !== minutes) {
      browser.alarms.create(REFRESH_ALARM, { periodInMinutes: minutes });
    }
  }
}

// vitest:refresh_engine (WP-3.3, docs/dev-plan/05): the cadence fixture; jitter; the 24 h pause after
// blocked or challenge; items whose capability is not unattended are never refreshed unattended; a
// successful check reports the values with its lease; missing host permission skips the site.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { FetchResponse } from '../adapters';
import {
  PAUSE_MS,
  alarmPeriodMinutes,
  cadence,
  dueMs,
  jitterMs,
  observationFromResult,
  runRefresh,
  siteOrigins,
  type RefreshAccount,
  type RefreshDeps,
} from './refresh';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const CADENCE = JSON.parse(
  readFileSync(
    new URL('../../../tools/fixtures/refresh-cadence-cases.json', import.meta.url),
    'utf8',
  ),
) as { cases: Obj[] };
const HIBID = new URL('../adapters/fixtures/hibid/timed_lot/', import.meta.url);
const hibidCase = JSON.parse(readFileSync(new URL('case.json', HIBID), 'utf8')) as Obj;
const hibidBody = (JSON.parse(readFileSync(new URL('responses.json', HIBID), 'utf8')) as Obj[])[0]
  .body;

const NOW = Date.parse('2026-10-12T21:10:00Z');
const MIN = 60_000;

/** An in-memory account: local rows, a KV store, refresh_claim and the reports it queued. */
function account(rows: { items: Obj[]; auctions: Obj[]; settings?: Obj }) {
  const kv = new Map<string, unknown>();
  const reports: { id: string; observation: Obj }[] = [];
  const claims: Obj[] = [];
  const table: Record<string, Obj[]> = {
    items: rows.items,
    auction_details: rows.auctions,
    user_settings: rows.settings ? [{ id: 'user-1', ...rows.settings }] : [],
  };
  const acct: RefreshAccount = {
    userId: 'user-1',
    store: {
      row: async (entity, id) => ((table[entity] ?? []).find((r) => r.id === id) ?? null) as never,
      rows: async (entity) => (table[entity] ?? []) as never,
      get: async <T>(key: string, fallback: T) => (kv.has(key) ? (kv.get(key) as T) : fallback),
      put: async (key, value) => void kv.set(key, structuredClone(value)),
    },
    claimRefresh: async (p) => {
      claims.push(p);
      return {
        items: (p.item_ids as string[]).map((id) => ({
          item_id: id,
          url: table.items.find((i) => i.id === id)!.source_url,
          site: 'hibid',
          lease_token: `lease-${id}`,
          until: new Date(NOW + 2 * MIN).toISOString(),
        })),
      };
    },
    report: async (_entity, id, observation) => void reports.push({ id, observation }),
  };
  return { acct, kv, reports, claims };
}

const lot = (id: string, extra: Obj = {}) => ({
  id,
  kind: 'timed',
  refresh_enabled: true,
  refresh_capability: 'unattended',
  observed_ends_at: '2026-10-13T00:11:10Z',
  observed_status: 'open',
  next_refresh_at: new Date(NOW - MIN).toISOString(),
  ...extra,
});
const item = (id: string, url = hibidCase.url as string) => ({
  id,
  type: 'auction',
  source_url: url,
  deleted_at: null,
});

function response(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: 'https://hibid.com/graphql',
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function deps(
  acct: RefreshAccount,
  over: Partial<RefreshDeps> = {},
): RefreshDeps & { clock: { t: number } } {
  const clock = { t: NOW };
  let n = 0;
  return {
    account: acct,
    fetch: vi.fn(async () => response(hibidBody)),
    hasOrigins: vi.fn(async () => true),
    now: () => clock.t,
    random: () => 0,
    uuid: () => `obs-${++n}`,
    clock,
    ...over,
  };
}

describe('refresh_engine: cadence', () => {
  it('passes every case of refresh-cadence-cases.json', () => {
    expect(CADENCE.cases.length).toBeGreaterThanOrEqual(20);
    for (const c of CADENCE.cases) {
      const got = cadence(c.kind, c.status, c.starts_at, c.ends_at, Date.parse(c.now));
      expect(
        { interval: got.intervalSeconds, next: got.nextMs && new Date(got.nextMs).toISOString() },
        c.name,
      ).toEqual({
        interval: c.interval_seconds,
        next: c.next_refresh_at && new Date(c.next_refresh_at).toISOString(),
      });
    }
  });

  it('runs the alarm every minute while anything is due within the hour, otherwise hourly', () => {
    expect(alarmPeriodMinutes([NOW + 59 * MIN], NOW)).toBe(1);
    expect(alarmPeriodMinutes([NOW - MIN], NOW)).toBe(1);
    expect(alarmPeriodMinutes([NOW + 61 * MIN, NOW + 6 * 60 * MIN], NOW)).toBe(60);
    expect(alarmPeriodMinutes([], NOW)).toBe(60);
  });
});

describe('refresh_engine: jitter', () => {
  it('adds up to 10% of the current interval to next_refresh_at', () => {
    expect(jitterMs(3600, () => 0)).toBe(0);
    expect(jitterMs(3600, () => 0.999999)).toBeLessThan(360_000);
    expect(jitterMs(3600, () => 0.5)).toBe(180_000);
    expect(jitterMs(null, () => 0.5)).toBe(0);
    // 5 h left: hourly, so at most 6 min of jitter.
    const row = lot('a', {
      observed_ends_at: new Date(NOW + 5 * 60 * MIN).toISOString(),
      next_refresh_at: new Date(NOW + 60 * MIN).toISOString(),
    });
    const entry = dueMs(row, undefined, NOW, () => 0.5)!;
    expect(entry.due_ms).toBe(NOW + 60 * MIN + 180_000);
  });

  it('keeps the jittered time while next_refresh_at stays, and draws again when it changes', () => {
    const random = vi.fn(() => 0.5);
    const row = lot('a', { next_refresh_at: new Date(NOW + 60 * MIN).toISOString() });
    const first = dueMs(row, undefined, NOW, random)!;
    expect(dueMs(row, first, NOW, random)).toBe(first);
    expect(random).toHaveBeenCalledTimes(1);
    const moved = { ...row, next_refresh_at: new Date(NOW + 120 * MIN).toISOString() };
    expect(dueMs(moved, first, NOW, random)!.next_refresh_at).toBe(moved.next_refresh_at);
    expect(random).toHaveBeenCalledTimes(2);
    expect(dueMs({ ...row, next_refresh_at: null }, first, NOW, random)).toBeNull();
  });

  it('does not check an item before its jittered time', async () => {
    // 3 h left: hourly; random 0.5 adds 3 min, so the item is due 2 min 59 s from now.
    const row = lot('a', {
      observed_ends_at: new Date(NOW + 3 * 60 * MIN).toISOString(),
      next_refresh_at: new Date(NOW - 1000).toISOString(),
    });
    const a = account({ items: [item('a')], auctions: [row] });
    const d = deps(a.acct, { random: () => 0.5 });
    const run = await runRefresh(d);
    expect(a.claims).toEqual([]);
    expect(run.periodMinutes).toBe(1);
    d.clock.t = NOW + 3 * MIN;
    await runRefresh(d);
    expect(a.claims.map((c) => c.item_ids)).toEqual([['a']]);
  });
});

describe('refresh_engine: a check', () => {
  it('claims the due item, fetches with the site cookies and reports the values with the lease', async () => {
    const a = account({ items: [item('a')], auctions: [lot('a')] });
    const d = deps(a.acct);
    const run = await runRefresh(d);
    expect(a.claims).toEqual([{ item_ids: ['a'], ttl_seconds: 120, limit: 20 }]);
    expect(d.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(d.fetch).mock.calls[0];
    expect(url).toBe('https://hibid.com/graphql');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect((init as Obj).headers?.cookie).toBeUndefined();
    expect(a.reports).toHaveLength(1);
    const { id, observation } = a.reports[0];
    expect(id).toBe('a');
    expect(observation).toMatchObject({
      id: 'obs-1',
      kind: 'refresh',
      status: 'ok',
      source: 'adapter:hibid',
      lease_token: 'lease-a',
      observed_at: new Date(NOW).toISOString(),
    });
    expect(observation.fields).toMatchObject({ currency: 'USD', status: 'open' });
    expect(typeof observation.fields.current_bid).toBe('number');
    expect(typeof observation.fields.bid_count).toBe('number');
    expect(Date.parse(observation.fields.ends_at)).toBeGreaterThan(NOW);
    expect(run.reported).toEqual({ ok: 1 });
    // Until the pull brings the new next_refresh_at, the item waits one interval on this device.
    expect(a.kv.get('refresh_schedule')).toMatchObject({ a: { due_ms: NOW + 3600_000 } });
  });

  it('reports a page without values as a failed check, never as fresh', () => {
    const empty = {
      site: 'hibid',
      kind: 'auction',
      url: hibidCase.url,
      source: 'adapter:hibid',
      auction: {
        current_bid: null,
        starting_bid: null,
        bid_count: null,
        starts_at: null,
        ends_at: null,
        tz_assumed: false,
        status: null,
      },
    } as never;
    expect(observationFromResult(empty, 'o', 'now')).toMatchObject({
      status: 'failed',
      error: 'no_values',
    });
  });

  it('reports other failures as failed with their code and does not pause the site', async () => {
    const a = account({ items: [item('a')], auctions: [lot('a')] });
    const d = deps(a.acct, { fetch: vi.fn(async () => response('oops', 502)) });
    await runRefresh(d);
    expect(a.reports[0].observation).toMatchObject({ status: 'failed', error: 'http_502' });
    expect(a.kv.get('refresh_pauses')).toEqual({});
  });
});

describe('refresh_engine: 24 h pause after blocked or challenge', () => {
  const challengePage =
    '<!doctype html><html><head><title>Just a moment...</title></head><body>' +
    '<div id="challenge-running"></div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';

  it.each([
    ['blocked', response('{}', 403)],
    ['challenge', response(challengePage, 403)],
  ])('%s: reports it, then skips the site on this device for 24 h', async (status, answer) => {
    const a = account({ items: [item('a'), item('b')], auctions: [lot('a'), lot('b')] });
    const d = deps(a.acct, { fetch: vi.fn(async () => answer) });
    const first = await runRefresh(d);
    expect(a.reports.map((r) => r.observation.status)).toEqual([status]);
    expect(a.reports[0].observation.lease_token).toBe('lease-a');
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(a.kv.get('refresh_pauses')).toEqual({ hibid: NOW + PAUSE_MS });
    expect(first.periodMinutes).toBe(60);

    d.clock.t = NOW + PAUSE_MS - MIN;
    await runRefresh(d);
    expect(a.claims).toHaveLength(1);
    expect(d.fetch).toHaveBeenCalledTimes(1);

    d.clock.t = NOW + PAUSE_MS + MIN;
    vi.mocked(d.fetch).mockImplementation(async () => response(hibidBody));
    await runRefresh(d);
    expect(a.claims).toHaveLength(2);
    expect(a.reports.slice(1).map((r) => r.observation.status)).toEqual(['ok', 'ok']);
  });
});

describe('refresh_engine: what is never refreshed unattended', () => {
  it('items whose capability is not unattended, items with refresh off and items in Trash', async () => {
    const a = account({
      items: [
        item('p'),
        item('v'),
        item('n'),
        item('off'),
        { ...item('t'), deleted_at: '2026-10-12T00:00:00Z' },
      ],
      auctions: [
        lot('p', { refresh_capability: 'open_page_only' }),
        lot('v', { refresh_capability: 'visit_only' }),
        lot('n', { refresh_capability: null }),
        lot('off', { refresh_enabled: false }),
        lot('t'),
      ],
    });
    const d = deps(a.acct);
    const run = await runRefresh(d);
    expect(a.claims).toEqual([]);
    expect(d.fetch).not.toHaveBeenCalled();
    expect(a.reports).toEqual([]);
    expect(run.periodMinutes).toBe(60);
  });

  it('nothing when refresh is off for the account', async () => {
    const a = account({
      items: [item('a')],
      auctions: [lot('a')],
      settings: { refresh_enabled: false },
    });
    const d = deps(a.acct);
    await runRefresh(d);
    expect(a.claims).toEqual([]);
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('a site without host permission is skipped; it is asked once per run', async () => {
    const a = account({ items: [item('a'), item('b')], auctions: [lot('a'), lot('b')] });
    const hasOrigins = vi.fn(async () => false);
    const d = deps(a.acct, { hasOrigins });
    await runRefresh(d);
    expect(hasOrigins).toHaveBeenCalledTimes(1);
    expect(hasOrigins).toHaveBeenCalledWith(siteOrigins('hibid'));
    expect(siteOrigins('hibid')).toEqual(['*://hibid.com/*', '*://*.hibid.com/*']);
    expect(a.claims).toEqual([]);
  });

  it("a house domain that a site claims by path needs that host's permission", () => {
    expect(siteOrigins('bidwrangler', 'bid.somehouse.com')).toEqual(['*://bid.somehouse.com/*']);
    expect(siteOrigins('bidwrangler', 'bid.wattsara.com')).toContain('*://*.wattsara.com/*');
  });

  it('only the items the server leased are read', async () => {
    const a = account({ items: [item('a'), item('b')], auctions: [lot('a'), lot('b')] });
    a.acct.claimRefresh = async () => ({
      items: [{ item_id: 'b', url: hibidCase.url, site: 'hibid', lease_token: 'lease-b' }],
    });
    const d = deps(a.acct);
    await runRefresh(d);
    expect(a.reports.map((r) => r.id)).toEqual(['b']);
  });
});

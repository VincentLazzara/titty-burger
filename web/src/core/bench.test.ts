// vitest:bench (WP-10.69): "Make Bench project" reaches Bench's import route as its plan says
// (POST <bench>/v1/import/saver, {saver_item_id, trash_after: false}, the session's token as a
// Bearer), a 401 is tried once more with a fresh token, the reply's project and address are used
// (a reply address that is not http(s) falls back to Bench's home), and every failure is a code the
// dialog words.
import { describe, expect, it, vi } from 'vitest';
import { hasMessage } from '@/messages/t';
import {
  BENCH_ERRORS,
  DEFAULT_BENCH_URL,
  benchUrl,
  makeBenchProject,
  type BenchDeps,
} from './bench';

const BASE = 'https://bench.example';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const OK = {
  project_id: 'p1',
  url: `${BASE}/#/projects/p1`,
  created: true,
  media: 3,
  trashed: false,
};

function deps(
  replies: (Response | Error)[],
  token: BenchDeps['token'] = vi.fn(async (refresh: boolean) => (refresh ? 'fresh' : 'old')),
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const next = replies.shift();
    if (!next) throw new TypeError('network');
    if (next instanceof Error) throw next;
    return next;
  });
  const d: BenchDeps = { base: BASE, fetch: fetch as unknown as typeof globalThis.fetch, token };
  return { d, calls, token, fetch };
}

describe('makeBenchProject', () => {
  it('posts the item id with trash_after false and the session’s token', async () => {
    const { d, calls } = deps([json(200, OK)]);
    expect(await makeBenchProject(d, 'item-1')).toEqual({
      ok: true,
      projectId: 'p1',
      url: `${BASE}/#/projects/p1`,
      created: true,
      media: 3,
      partial: false,
      skipped: 0,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/v1/import/saver`);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({
      authorization: 'Bearer old',
      'content-type': 'application/json',
    });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      saver_item_id: 'item-1',
      trash_after: false,
    });
  });

  it('says when the item already had a project', async () => {
    const { d } = deps([json(200, { ...OK, created: false })]);
    expect(await makeBenchProject(d, 'item-1')).toMatchObject({ ok: true, created: false });
  });

  it('tries a 401 once more with a fresh token', async () => {
    const { d, calls, token } = deps([json(401, { error: 'unauthorized' }), json(200, OK)]);
    expect(await makeBenchProject(d, 'item-1')).toMatchObject({ ok: true, projectId: 'p1' });
    expect(token).toHaveBeenNthCalledWith(1, false);
    expect(token).toHaveBeenNthCalledWith(2, true);
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer fresh');
  });

  it('is signed_out after two 401s, or with no session, without calling Bench', async () => {
    const twice = deps([json(401, {}), json(401, {})]);
    expect(await makeBenchProject(twice.d, 'item-1')).toEqual({ ok: false, error: 'signed_out' });
    expect(twice.calls).toHaveLength(2);
    const none = deps(
      [],
      vi.fn(async () => null),
    );
    expect(await makeBenchProject(none.d, 'item-1')).toEqual({ ok: false, error: 'signed_out' });
    expect(none.fetch).not.toHaveBeenCalled();
  });

  it('words every other failure', async () => {
    const cases: [Response | Error, string][] = [
      [new TypeError('Failed to fetch'), 'offline'],
      [json(404, { error: 'not_found' }), 'not_found'],
      [json(403, { error: 'forbidden' }), 'not_found'],
      [json(502, {}), 'unavailable'],
      [json(400, { error: 'bad_request' }), 'failed'],
      [json(200, { nothing: true }), 'failed'],
      [new Response('not json', { status: 200 }), 'failed'],
    ];
    for (const [reply, error] of cases) {
      const { d } = deps([reply]);
      expect(await makeBenchProject(d, 'item-1'), error).toEqual({ ok: false, error });
    }
  });

  it('passes on a partial import (some pictures not copied)', async () => {
    const { d } = deps([json(200, { ...OK, media: 1, partial: true, skipped: 2 })]);
    expect(await makeBenchProject(d, 'item-1')).toMatchObject({
      ok: true,
      media: 1,
      partial: true,
      skipped: 2,
    });
  });

  it('opens Bench’s home when the reply’s address is not a web address', async () => {
    for (const url of ['javascript:alert(1)', 42, undefined]) {
      const { d } = deps([json(200, { ...OK, url })]);
      expect(await makeBenchProject(d, 'item-1')).toMatchObject({ ok: true, url: `${BASE}/` });
    }
    const relative = deps([json(200, { ...OK, url: '/#/projects/p1' })]);
    expect(await makeBenchProject(relative.d, 'item-1')).toMatchObject({
      url: `${BASE}/#/projects/p1`,
    });
  });
});

describe('the Bench address and messages', () => {
  it('defaults to the hosted Bench without a build address', () => {
    expect(benchUrl()).toBe(DEFAULT_BENCH_URL);
    expect(DEFAULT_BENCH_URL).toBe('https://bench.bench-hub.workers.dev');
  });

  it('has a message for every failure code', () => {
    expect(BENCH_ERRORS.filter((code) => !hasMessage(`bench.error.${code}`))).toEqual([]);
  });
});

// vitest:smart_ask (WP-10.55): a sentence reaches assistant-rule as its README contract says
// (protocol_version 2, the sentence, the user's other collections by id and name, tag names and
// sites, the session's token and the anon key), a 401 is tried once more with a fresh token, a
// reply is used only when its rule is valid, and every failure is a code the editor words, with
// what the model could not use passed on.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it, vi } from 'vitest';
import { askContext, askRule, type AskDeps } from './smart_ask';
import { LibraryIndex } from './scope';

const RULE = { v: 1, match: 'all', when: [{ field: 'read', is: false }] };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deps(
  replies: Response[],
  token: AskDeps['token'] = vi.fn(async (refresh: boolean) => (refresh ? 'fresh' : 'old')),
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const next = replies.shift();
    if (!next) throw new TypeError('network');
    return next;
  });
  const d: AskDeps = {
    endpoint: 'http://stack/functions/v1/assistant-rule',
    anonKey: 'anon',
    fetch: fetch as unknown as typeof globalThis.fetch,
    token,
  };
  return { d, calls, token };
}

const input = {
  sentence: '  unread articles from this week ',
  collections: [{ id: uuid7(), name: 'Kitchen' }],
  tags: ['baking'],
  sites: ['nytimes.com'],
};

describe('askRule', () => {
  it('posts the contract’s body with the token and returns the rule, summary and unmatched', async () => {
    const { d, calls } = deps([
      json(200, {
        status: 'ok',
        rule: RULE,
        summary: 'Unread items',
        unmatched: ['this week'],
        model: 'm',
      }),
    ]);
    const reply = await askRule(d, input);
    expect(reply).toEqual({
      ok: true,
      rule: RULE,
      summary: 'Unread items',
      unmatched: ['this week'],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://stack/functions/v1/assistant-rule');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer old');
    expect(headers.apikey).toBe('anon');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      protocol_version: 2,
      sentence: 'unread articles from this week',
      collections: input.collections,
      tags: ['baking'],
      sites: ['nytimes.com'],
    });
  });

  it('tries a 401 once more with a fresh token', async () => {
    const { d, calls } = deps([
      json(401, { error: 'unauthorized' }),
      json(200, { status: 'ok', rule: RULE, summary: 's', unmatched: [] }),
    ]);
    expect((await askRule(d, input)).ok).toBe(true);
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer fresh');
  });

  it('words each failure, keeping what could not be used', async () => {
    const cases: [Response, string][] = [
      [json(422, { error: 'not_a_rule', unmatched: ['cheap'] }), 'not_a_rule'],
      [json(422, { error: 'refused' }), 'refused'],
      [json(402, { error: 'budget_exhausted' }), 'budget_exhausted'],
      [json(503, { error: 'model_not_configured' }), 'unavailable'],
      [json(502, { error: 'model_unavailable' }), 'unavailable'],
      [json(404, {}), 'unavailable'],
      [json(400, { error: 'invalid_tags' }), 'failed'],
      [json(401, {}), 'signed_out'],
      // A reply whose rule the database would refuse is not used.
      [json(200, { status: 'ok', rule: { v: 1, match: 'all', when: [] }, summary: '' }), 'failed'],
    ];
    for (const [res, error] of cases) {
      const extra = error === 'signed_out' ? [json(401, {})] : [];
      const { d } = deps([res, ...extra]);
      const reply = await askRule(d, input);
      expect(reply.ok, error).toBe(false);
      if (!reply.ok) expect(reply.error).toBe(error);
    }
    const { d } = deps([json(422, { error: 'not_a_rule', unmatched: ['cheap', 4] })]);
    const reply = await askRule(d, input);
    expect(!reply.ok && reply.unmatched).toEqual(['cheap']);
  });

  it('is offline when the network fails, signed out without a token, and asks nothing for no sentence', async () => {
    expect(await askRule(deps([]).d, input)).toMatchObject({ ok: false, error: 'offline' });
    const none = deps(
      [],
      vi.fn(async () => null),
    );
    expect(await askRule(none.d, input)).toMatchObject({ ok: false, error: 'signed_out' });
    const empty = deps([]);
    expect(await askRule(empty.d, { ...input, sentence: '   ' })).toMatchObject({ ok: false });
    expect(empty.calls).toHaveLength(0);
  });
});

describe('askContext', () => {
  it('sends the other collections, tag names by use and sites by use', () => {
    const self = uuid7();
    const other = uuid7();
    const a = uuid7();
    const b = uuid7();
    const c = uuid7();
    const index = new LibraryIndex({
      items: [
        { id: a, type: 'bookmark', source_domain: 'nytimes.com', deleted_at: null },
        { id: b, type: 'bookmark', source_domain: 'nytimes.com', deleted_at: null },
        { id: c, type: 'bookmark', source_domain: 'bbc.co.uk', deleted_at: null },
      ] as Row[],
      collections: [
        { id: self, name: 'Reading', parent_id: null, sort_key: 'a', deleted_at: null },
        { id: other, name: 'Kitchen', parent_id: null, sort_key: 'b', deleted_at: null },
      ] as Row[],
      item_collections: [],
      item_tags: [
        { id: uuid7(), item_id: a, tag: 'Food', tag_norm: 'food', added_at: '1', deleted_at: null },
        { id: uuid7(), item_id: b, tag: 'Food', tag_norm: 'food', added_at: '1', deleted_at: null },
        { id: uuid7(), item_id: c, tag: 'News', tag_norm: 'news', added_at: '1', deleted_at: null },
      ] as Row[],
      reading_content: [],
    });
    expect(askContext(index, self)).toEqual({
      collections: [{ id: other, name: 'Kitchen' }],
      tags: ['food', 'news'],
      sites: ['nytimes.com', 'bbc.co.uk'],
    });
  });
});

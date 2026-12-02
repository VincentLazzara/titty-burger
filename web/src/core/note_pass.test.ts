// vitest:note_pass (WP-10.47): which tags the note pass added (by row id), the collection it
// suggests, and when the tidied text is written: only on the body it was made from, only for new
// notes, once per tidy across devices (user_overrides.ai_format), with Undo only while untouched.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aiTagId,
  formatPlan,
  isAiTag,
  NS_AI_TAG,
  sha256Hex,
  suggestedCollection,
  tidiedFrom,
} from './note_pass';

const fixture = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/uuid-namespaces.json', import.meta.url), 'utf8'),
) as {
  namespaces: Record<string, string>;
  cases: { namespace: string; name: string; uuid: string }[];
};

const BODY = 'call mom sunday. buy grout';
const TIDY = '- Call Mom Sunday.\n- Buy grout.';
const NOTE = { id: 'n1', type: 'note', created_at: '2026-11-12T10:00:00Z', body_md: BODY };
const REV = {
  id: 'r1',
  item_id: 'n1',
  parent_rev_id: null,
  body_md: BODY,
  created_at: '2026-11-12T10:00:00Z',
};
const account = { deviceId: 'dev-1' };

async function attrs(extra: Record<string, unknown> = {}) {
  return {
    id: 'n1',
    ai_title: 'Call Mom',
    ai_named_at: '2026-11-12T10:05:00Z',
    ai_facts: {
      tags: ['family', 'home repair'],
      collection_id: 'c1',
      formatted: TIDY,
      formatted_from: await sha256Hex(BODY),
    },
    ...extra,
  };
}

describe('note pass', () => {
  it('uses the NS_AI_TAG namespace of the fixture', () => {
    expect(fixture.namespaces.NS_AI_TAG).toBe(NS_AI_TAG);
    for (const c of fixture.cases.filter((x) => x.namespace === 'NS_AI_TAG')) {
      const i = c.name.indexOf(':');
      expect(aiTagId(c.name.slice(0, i), c.name.slice(i + 1))).toBe(c.uuid);
    }
  });

  it('knows its tags by row id, so a tag the user typed back in is theirs', () => {
    expect(isAiTag('n1', { norm: 'family', rowIds: [aiTagId('n1', 'family')] })).toBe(true);
    expect(isAiTag('n1', { norm: 'family', rowIds: ['user-row'] })).toBe(false);
    expect(isAiTag('n1', { norm: 'family', rowIds: [aiTagId('n1', 'family'), 'user-row'] })).toBe(
      false,
    );
  });

  it('suggests a live collection for a note in none, until dismissed', async () => {
    const a = await attrs();
    expect(suggestedCollection(NOTE, a, new Set(), new Set(['c1']))).toBe('c1');
    expect(suggestedCollection(NOTE, a, new Set(['c2']), new Set(['c1', 'c2']))).toBeNull();
    expect(suggestedCollection(NOTE, a, new Set(), new Set(['c2']))).toBeNull();
    const dismissed = await attrs({ user_overrides: { ai_collection: false } });
    expect(suggestedCollection(NOTE, dismissed, new Set(), new Set(['c1']))).toBeNull();
    expect(
      suggestedCollection({ ...NOTE, type: 'image' }, a, new Set(), new Set(['c1'])),
    ).toBeNull();
  });

  it('writes the tidied text on top of the body it was made from, as this device', async () => {
    const plan = await formatPlan(account, NOTE, await attrs(), [REV]);
    expect(plan?.from).toBe(await sha256Hex(BODY));
    expect(plan?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(plan?.fields).toEqual({
      item_id: 'n1',
      parent_rev_id: 'r1',
      resolves: [],
      device_id: 'dev-1',
      body_md: TIDY,
    });
  });

  it('never overwrites a note that changed, is in conflict, is old, was tidied or undone', async () => {
    const a = await attrs();
    const from = await sha256Hex(BODY);
    const typed = { ...REV, id: 'r2', parent_rev_id: 'r1', body_md: `${BODY} and paint` };
    expect(await formatPlan(account, NOTE, a, [REV, typed]), 'typed since').toBeNull();
    const other = { ...REV, id: 'r3', body_md: 'other device' };
    expect(await formatPlan(account, NOTE, a, [REV, other]), 'two leaves').toBeNull();
    const old = await attrs({ ai_named_at: '2026-11-30T10:00:00Z' });
    expect(await formatPlan(account, NOTE, old, [REV]), 'an old note').toBeNull();
    const applied = await attrs({ user_overrides: { ai_format: from } });
    expect(await formatPlan(account, NOTE, applied, [REV]), 'tidied elsewhere').toBeNull();
    const off = await attrs({ user_overrides: { ai_format: false } });
    expect(await formatPlan(account, NOTE, off, [REV]), 'undone').toBeNull();
  });

  it('offers Undo only while the note shows exactly the tidied text', async () => {
    const from = await sha256Hex(BODY);
    const a = await attrs({ user_overrides: { ai_format: from } });
    const tidied = { ...REV, id: 'r5', parent_rev_id: 'r1', body_md: TIDY };
    expect(tidiedFrom(NOTE, a, [REV, tidied])).toBe(BODY);
    const typedOn = { ...tidied, body_md: `${TIDY}\n- Paint.` };
    expect(tidiedFrom(NOTE, a, [REV, typedOn]), 'typed on').toBeNull();
    expect(tidiedFrom(NOTE, await attrs(), [REV, tidied]), 'not applied').toBeNull();
  });
});

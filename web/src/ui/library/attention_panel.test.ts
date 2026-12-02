// vitest:attention_panel (phase 8, WP-10.12): the Needs attention panel lists the same failed
// assets as Account.attention() (the library's badge count): a website's preview or icon whose
// object was lost is looked up again, so it is not listed (tools/fixtures/attention-asset-cases.json).
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '@/test/account';
import { attentionEntries, entryName } from './AttentionPanel';

const USER = '0192f000-0000-7000-8000-00000000a11e';
const ITEM = '0192f000-0000-7000-8000-0000000017e1';

function asset(n: number, role: string, state: string): Row {
  return {
    id: `0192f000-0000-7000-8000-0000000a55e${n}`,
    user_id: USER,
    item_id: ITEM,
    role,
    state,
    deleted_at: null,
  } as unknown as Row;
}

describe('Needs attention entries', () => {
  it('lists failed assets the user can act on, never a lost preview or icon', async () => {
    const { account } = await offlineAccount(USER);
    const rows = [
      asset(1, 'original', 'failed'),
      asset(2, 'preview', 'failed'),
      asset(3, 'icon', 'failed'),
      asset(4, 'thumbnail', 'uploaded'),
    ];
    await seed(
      account,
      rows.map((row) => ({ entity: 'assets', row })),
    );
    const entries = await attentionEntries(account);
    expect(entries).toEqual([{ key: rows[0].id, kind: 'asset_failed', itemId: ITEM }]);
    expect(entries.map((e) => e.kind)).toEqual(await account.attention());
  });
});

describe('an entry’s name', () => {
  const titles = (id: string) => (id === ITEM ? 'Brass lamp' : null);
  it('is the item’s title, “Your settings” for a settings change, else “Not an item”', () => {
    expect(entryName({ key: 'a', kind: 'forbidden_field', itemId: ITEM }, titles)).toBe(
      'Brass lamp',
    );
    expect(
      entryName(
        { key: 'b', kind: 'forbidden_field', itemId: null, entity: 'user_settings' },
        titles,
      ),
    ).toBe('Your settings');
    expect(entryName({ key: 'c', kind: 'forbidden_field', itemId: null }, titles)).toBe(
      'Not an item',
    );
  });
});

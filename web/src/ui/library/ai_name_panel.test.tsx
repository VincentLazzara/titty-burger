// @vitest-environment jsdom
// vitest:ai_name_panel (WP-10.38, ADR-0019; Direction A): the overlay marks an AI name with one
// quiet line ("Named from the picture" for a picture) and the text buttons Undo and Rename; the
// facts moved out of the saved title are one line of text for the description slot, and the title
// as saved is kept for Info. Undo writes the user's own override and offers the name back; Rename
// writes items.title (the user's title wins). Nothing else is written.
import 'fake-indexeddb/auto';
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiNameOf, withAiNames } from '@/core/ai_title';
import { offlineAccount, seed } from '@/test/account';
import { AppContext, type AppState } from '@/ui/app/context';
import { AiNameLine, aiFactsText, aiOriginal, factChips } from './AiName';

afterEach(() => cleanup());

const HEX = 'caf2421abbea00f89e0eba367fd0caf2421abbea00f89e0eba367fd0caf24210.jpg';
const ITEM: Row = { id: '0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c01', type: 'image', title: HEX };
const ATTRS: Row = {
  id: ITEM.id,
  ai_title: 'Ink Poem',
  ai_basis: HEX,
  ai_facts: {
    dimensions: '21.5 x 9 in',
    count: 2,
    materials: ['ink on paper'],
    details: ['Signed'],
  },
  ai_model: 'claude-haiku-5-5',
};

async function setup(attrs: Row = ATTRS) {
  const { account } = await offlineAccount('user-ai');
  await seed(account, [
    { entity: 'items', row: ITEM },
    { entity: 'item_attributes', row: attrs },
  ]);
  const app = { account, notify: vi.fn() } as unknown as AppState;
  const shown = (attrsNow: Row) => withAiNames([ITEM], [attrsNow])[0];
  const view = render(
    <AppContext.Provider value={app}>
      <AiNameLine item={shown(attrs)} />
    </AppContext.Provider>,
  );
  const rerender = (item: Row) =>
    view.rerender(
      <AppContext.Provider value={app}>
        <AiNameLine item={item} />
      </AppContext.Provider>,
    );
  const outbox = async () =>
    (await account.store.db.outbox.toArray()).map((o) => ({
      entity: o.entity,
      fields: (o as unknown as { change: { fields: Record<string, unknown> } }).change.fields,
    }));
  return { account, app, rerender, outbox, shown };
}

describe('AiNameLine', () => {
  it('marks the AI name on one line, its facts as one paragraph and the saved title for Info', async () => {
    const s = await setup();
    const line = screen.getByTestId('ai-name');
    expect(line.textContent).toBe('Named from the picture' + 'Undo' + 'Rename');
    expect(screen.getByRole('button', { name: 'Undo' }).hasAttribute('title')).toBe(false);
    const item = s.shown(ATTRS);
    expect(aiFactsText(item)).toBe('21.5 x 9 in · Set of 2 · ink on paper · Signed');
    expect(aiOriginal(item)).toBe(HEX);
  });

  it('leads a page’s facts with its summary, and has none without an AI name', () => {
    const page = withAiNames(
      [{ ...ITEM, type: 'bookmark' }],
      [{ ...ATTRS, ai_facts: { summary: 'A tram map.', details: ['Lisbon'] } }],
    )[0];
    expect(aiFactsText(page)).toBe('A tram map. · Lisbon');
    expect(aiFactsText({ id: 'x', type: 'image', title: 'Plain' })).toBeNull();
  });

  it('Undo writes only the user override and offers the name back', async () => {
    const s = await setup();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    });
    const writes = await s.outbox();
    expect(writes).toHaveLength(1);
    expect(writes[0].entity).toBe('item_attributes');
    expect(writes[0].fields).toEqual({ user_overrides: { ai_title: false } });
    const row = (await s.account.store.db.rows.get(['item_attributes', ITEM.id]))!.data as Row;
    expect(aiNameOf(ITEM, row)).toBeNull();
    s.rerender(s.shown(row));
    await waitFor(() => expect(screen.getByText('AI suggestion: Ink Poem')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    });
    expect((await s.outbox()).at(-1)?.fields).toEqual({ user_overrides: { ai_title: null } });
  });

  it('Rename saves the typed title as the item title', async () => {
    const s = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
    expect(input.value).toBe('Ink Poem');
    fireEvent.change(input, { target: { value: 'Poem from Grandma' } });
    await act(async () => {
      fireEvent.submit(input.closest('form')!);
    });
    const writes = await s.outbox();
    expect(writes).toEqual([{ entity: 'items', fields: { title: 'Poem from Grandma' } }]);
    const item = (await s.account.store.db.rows.get(['items', ITEM.id]))!.data as Row;
    expect(aiNameOf(item, ATTRS)).toBeNull();
  });

  it('shows nothing for an item without an AI name', async () => {
    const { account } = await offlineAccount('user-ai-2');
    const app = { account, notify: vi.fn() } as unknown as AppState;
    const { container } = render(
      <AppContext.Provider value={app}>
        <AiNameLine item={{ id: 'x', type: 'note', title: 'Groceries' }} />
      </AppContext.Provider>,
    );
    expect(container.textContent).toBe('');
  });
});

describe('factChips', () => {
  it('lists the facts in a fixed order and skips a count of one', () => {
    expect(
      factChips({ details: ['Framed'], brand: 'Kohler', count: 1, dimensions: '13 in' }),
    ).toEqual(['13 in', 'Kohler', 'Framed']);
    expect(factChips(null)).toEqual([]);
  });
});

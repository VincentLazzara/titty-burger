// vitest:page_undo_toast (round 2, 2026-11-29: after ⌘Z undid "Move into notebook", its toast
// "Moved 46 lines into 7 pages" stayed and nothing said it was undone): a page edit's toast
// offers Undo, and when that edit is undone, however (the toast, ⌘Z, the page's undo button),
// the toast says so in its place; redone, it offers Undo again. Real PageEditor on an offline
// account, real notebook moves and deletes.
import { describe, expect, it, vi } from 'vitest';
import { offlineAccount, seed } from '../../test/account';
import { PageEditor } from '@/core/page/editor';
import { buildPage, type Page } from '@/core/page/model';
import {
  deletePage,
  insertNotebook,
  moveTextIntoNotebook,
  type NotebookDeps,
} from '@/core/page/notebook';
import { Organizer } from '@/core/organize';
import type { NotifyOptions } from '@/ui/app/context';
import { offerPageUndo, undoTag } from './undo_toast';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function harness() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Home', deleted_at: null, field_versions: {} } },
  ]);
  let current: Page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const refresh = async () => {
    const live = new Set(
      (await account.store.rows('item_collections'))
        .filter((r) => r.deleted_at == null && r.collection_id === C)
        .map((r) => r.item_id as string),
    );
    current = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: await account.store.rows('collection_places'),
      members: (await account.store.rows('items')).filter(
        (i) => i.deleted_at == null && live.has(i.id),
      ),
    });
  };
  const editor = new PageEditor(account, C, () => current);
  const deps: NotebookDeps = {
    editor,
    account,
    organize: new Organizer(account),
    collectionId: C,
    page: () => current,
    settle: refresh,
  };
  const notify = vi.fn<(m: string, o?: NotifyOptions | 'info' | 'error') => void>();
  /** The toasts as the window shows them: one per key, the newest in its place. */
  const shown = () => {
    const byKey = new Map<string, { message: string; undo: boolean }>();
    for (const [message, o] of notify.mock.calls) {
      const opts = typeof o === 'object' ? o : {};
      byKey.set(opts.key ?? message, { message, undo: Boolean(opts.action) });
    }
    return [...byKey.values()];
  };
  const pressUndo = () => {
    const opts = notify.mock.lastCall![1] as NotifyOptions;
    opts.action!.run();
  };
  return { account, editor, deps, refresh, notify, shown, pressUndo };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a page edit’s toast', () => {
  it('says the edit was undone when ⌘Z undoes it, and offers Undo again on redo', async () => {
    const h = await harness();
    const a = await h.editor.addBlock('text', { doc: para('one') });
    const b = await h.editor.addBlock('text', { doc: para('two') });
    await h.refresh();
    const tag = undoTag('move-into-notebook');
    await moveTextIntoNotebook(h.deps, [a, b], undefined, null, tag);
    offerPageUndo(h.notify, h.editor, tag, { message: 'Moved 2 lines into a new notebook' });
    expect(h.shown()).toEqual([{ message: 'Moved 2 lines into a new notebook', undo: true }]);
    // ⌘Z (the page's undo): the toast says it is undone, in its place, with no Undo.
    expect(await h.editor.undo()).toBe(true);
    expect(h.shown()).toEqual([
      { message: 'Undone: Moved 2 lines into a new notebook', undo: false },
    ]);
    // ⇧⌘Z: the toast offers Undo again, and its Undo takes the same step.
    expect(await h.editor.redo()).toBe(true);
    expect(h.shown()).toEqual([{ message: 'Moved 2 lines into a new notebook', undo: true }]);
    h.pressUndo();
    await vi.waitFor(() =>
      expect(h.shown()).toEqual([
        { message: 'Undone: Moved 2 lines into a new notebook', undo: false },
      ]),
    );
    await h.refresh();
    expect(h.editor.canRedo).toBe(true);
  });

  it('says so once when the toast’s Undo takes it, and its Undo after ⌘Z does nothing', async () => {
    const h = await harness();
    const { blockId } = await insertNotebook(h.deps, {}, { title: 'One' });
    void blockId;
    await h.refresh();
    const page = (await h.account.store.rows('items')).find((r) => r.title === 'One')!;
    const tag = await deletePage(h.deps, page.id);
    offerPageUndo(h.notify, h.editor, tag, {
      message: 'Deleted “One”',
      undone: 'Restored “One”',
    });
    const toast = h.notify.mock.lastCall![1] as NotifyOptions;
    await h.editor.undo();
    expect(h.shown()).toEqual([{ message: 'Restored “One”', undo: false }]);
    const calls = h.notify.mock.calls.length;
    toast.action!.run();
    await settle();
    expect(h.notify.mock.calls.length).toBe(calls);
    expect((await h.account.store.row('items', page.id))?.deleted_at).toBeNull();
  });

  it('says an older edit was undone when its toast’s Undo takes it from under newer ones', async () => {
    const h = await harness();
    const onUndone = vi.fn();
    const tag = undoTag('test');
    await h.editor.transaction((tx) => tx.addBlock('text', { doc: para('first') }), tag);
    offerPageUndo(h.notify, h.editor, tag, { message: 'Added a line', onUndone });
    await h.editor.addBlock('text', { doc: para('newer') });
    h.pressUndo();
    await vi.waitFor(() => expect(onUndone).toHaveBeenCalledTimes(1));
    expect(h.shown()).toEqual([{ message: 'Undone: Added a line', undo: false }]);
  });

  it('shows the message alone when the edit changed nothing', async () => {
    const h = await harness();
    const tag = undoTag('test');
    await h.editor.transaction(async () => undefined, tag);
    offerPageUndo(h.notify, h.editor, tag, { message: 'Nothing to do' });
    expect(h.shown()).toEqual([{ message: 'Nothing to do', undo: false }]);
  });
});

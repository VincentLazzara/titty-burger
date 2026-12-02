// vitest:move_into (WP-10.67, feedback 2026-11-17): moving cards from a page into a subcollection
// adds them to the child and takes them out of the page's collection; Undo reverses exactly that.
import { describe, expect, it, vi } from 'vitest';
import type { LibraryIndex } from '@/core/scope';
import { libraryApp } from '@/test/library_app';
import { libraryUndo } from '@/ui/library/undo';
import { moveIntoSubcollection, planMove, type MoveIntoApp } from './move_into';

function index(members: Record<string, string[]>): LibraryIndex {
  return {
    byId: new Map(Object.keys(members).map((id) => [id, { id }])),
    memberships: new Map(Object.entries(members).map(([id, cs]) => [id, new Set(cs)])),
    collectionById: new Map([
      ['apt', { id: 'apt', name: 'Apartment' }],
      ['bath', { id: 'bath', name: 'Bathroom' }],
    ]),
  } as unknown as LibraryIndex;
}

function app(members: Record<string, string[]>) {
  const calls: [boolean, string[], string][] = [];
  const notes: { message: string; undo?: () => void }[] = [];
  const a: MoveIntoApp = {
    library: { index: index(members) },
    organize: {
      setMembership: vi.fn(async (m: boolean, ids: string[], c: string) => {
        calls.push([m, ids, c]);
      }),
    } as unknown as MoveIntoApp['organize'],
    notify: (message, opts) =>
      notes.push({
        message,
        undo: typeof opts === 'object' ? opts.action?.run : undefined,
      }),
  };
  return { a, calls, notes };
}

describe('moving into a subcollection', () => {
  it('plans what changes', () => {
    const idx = index({ towel: ['apt'], tap: ['apt', 'bath'], soap: [] });
    expect(planMove(idx, ['towel', 'tap', 'soap', 'gone'], 'apt', 'bath')).toEqual({
      added: ['towel', 'soap'],
      removed: ['towel', 'tap'],
    });
  });

  it('adds to the child, leaves the parent, and Undo puts it back', async () => {
    const { a, calls, notes } = app({ towel: ['apt'] });
    expect(await moveIntoSubcollection(a, ['towel'], 'apt', 'bath')).toBe(true);
    expect(calls).toEqual([
      [true, ['towel'], 'bath'],
      [false, ['towel'], 'apt'],
    ]);
    expect(notes[0].message).toBe('Moved 1 item to Bathroom');
    notes[0].undo!();
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls.slice(2)).toEqual([
      [true, ['towel'], 'apt'],
      [false, ['towel'], 'bath'],
    ]);
    await vi.waitFor(() => expect(notes[1]?.message).toBe('Moved 1 item back to Apartment'));
  });

  // Round 2 (2026-11-29): the Undo was the toast's alone, so ⌘Z undid an older step and the
  // toast went on offering Undo. ⌘Z takes it now, and the toast says it is back.
  it('is undone by ⌘Z too, and the toast then says the items are back, in its place', async () => {
    libraryUndo.clear();
    const { a, calls, notes } = app({ towel: ['apt'] });
    const keys: (string | undefined)[] = [];
    const notify = a.notify;
    a.notify = (message, opts) => {
      keys.push(typeof opts === 'object' ? opts.key : undefined);
      notify(message, opts);
    };
    await moveIntoSubcollection(a, ['towel'], 'apt', 'bath');
    expect(await libraryUndo.undo()).toBe(true);
    expect(calls.slice(2)).toEqual([
      [true, ['towel'], 'apt'],
      [false, ['towel'], 'bath'],
    ]);
    expect(notes.map((n) => n.message)).toEqual([
      'Moved 1 item to Bathroom',
      'Moved 1 item back to Apartment',
    ]);
    expect(keys[1]).toBe(keys[0]);
    expect(notes[1].undo).toBeUndefined();
    // The toast's Undo after ⌘Z does nothing more.
    notes[0].undo!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(4);
  });

  // Round 2 review (2026-12-01): ⌘Z reaches the move at any time later, and its undo put the
  // items back in the page's collection even after they were moved on (another device). It undoes
  // only while the memberships are as the move left them, and redoes only while they are as the
  // undo left them. Real Organizer on an offline account.
  it('undoes and redoes only while the memberships are as it left them', async () => {
    const lib = await libraryApp({
      items: ['towel'],
      collections: { apt: 'Apartment', bath: 'Bathroom', kitchen: 'Kitchen' },
      memberships: { towel: ['apt'] },
    });
    const notes: [string, unknown][] = [];
    const a: MoveIntoApp = {
      library: { index: (await lib.read()).index },
      organize: lib.organize,
      notify: (message, opts) => notes.push([message, opts]),
    };
    libraryUndo.clear();
    libraryUndo.reader = lib.store;
    try {
      await moveIntoSubcollection(a, ['towel'], 'apt', 'bath');
      expect(await lib.collectionsOf('towel')).toEqual(['bath']);
      expect(await libraryUndo.undo()).toBe(true);
      expect(await lib.collectionsOf('towel')).toEqual(['apt']);
      // Undone, then moved to Kitchen on another device: ⇧⌘Z leaves it there.
      await lib.organize.setMembership(false, ['towel'], 'apt');
      await lib.organize.setMembership(true, ['towel'], 'kitchen');
      expect(await libraryUndo.redo()).toBe(false);
      expect(await lib.collectionsOf('towel')).toEqual(['kitchen']);

      libraryUndo.clear();
      await lib.organize.setMembership(true, ['towel'], 'apt');
      await lib.organize.setMembership(false, ['towel'], 'kitchen');
      await moveIntoSubcollection(a, ['towel'], 'apt', 'bath');
      // Moved on from Bathroom to Kitchen on another device: ⌘Z leaves it there, and says so.
      await lib.organize.setMembership(false, ['towel'], 'bath');
      await lib.organize.setMembership(true, ['towel'], 'kitchen');
      expect(await libraryUndo.undo()).toBe(false);
      expect(await lib.collectionsOf('towel')).toEqual(['kitchen']);
      expect(notes.at(-1)).toEqual([
        'Changed since, so nothing to undo',
        { key: 'move-into:bath' },
      ]);
    } finally {
      libraryUndo.reader = null;
      libraryUndo.clear();
    }
  });

  it('says so when there is nothing to move', async () => {
    const { a, calls, notes } = app({ tap: ['bath'] });
    expect(await moveIntoSubcollection(a, ['tap'], 'apt', 'bath')).toBe(false);
    expect(calls).toEqual([]);
    expect(notes[0].message).toBe('Already in Bathroom');
  });

  it('puts things back when only half the move went through', async () => {
    const { a, calls, notes } = app({ towel: ['apt'] });
    (a.organize.setMembership as ReturnType<typeof vi.fn>).mockImplementation(
      async (m: boolean, ids: string[], c: string) => {
        calls.push([m, ids, c]);
        if (!m && c === 'apt') throw new Error('offline');
      },
    );
    expect(await moveIntoSubcollection(a, ['towel'], 'apt', 'bath')).toBe(false);
    expect(calls).toEqual([
      [true, ['towel'], 'bath'],
      [false, ['towel'], 'apt'],
      [false, ['towel'], 'bath'],
    ]);
    expect(notes).toHaveLength(1);
    expect(notes[0].undo).toBeUndefined();
  });
});

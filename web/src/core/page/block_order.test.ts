// vitest:block_order (E1, docs/quality/2026-11-29-first-use.md; the user, 2026-11-29: "Can't paste
// notes without the whole thing borking"): any multi-insert, move or delete in one edit keeps the
// other blocks' order, the new blocks together and in order, in the page body and in a tab, with
// blocks hidden from the view and blocks in other tabs. The page the UI last drew lags the edit's
// own writes (and a queued edit's), so these run several edits without drawing the page between
// them, as a paste does. Property-style: every case is a seeded random page.
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../../test/account';
import { Organizer } from '../organize';
import { sequence } from '../sortKey';
import { PageEditor } from './editor';
import { buildPage, type Page } from './model';
import { moveTextIntoNotebook } from './notebook';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';

/** A small seeded PRNG (mulberry32): the same cases every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function harness() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Home', deleted_at: null, field_versions: {} } },
  ]);
  let ids = 0;
  const newId = () =>
    `01920000-0000-7000-8000-${(0xb00 + (ids += 1)).toString(16).padStart(12, '0')}`;
  let drawn: Page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  /** Rebuilds the page from the stored rows, as the UI does once the rows come back. */
  const draw = async () => {
    drawn = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: [],
      members: [],
    });
  };
  const editor = new PageEditor(account, C, () => drawn, { newId });
  /** The ids in a container as stored now (null: the body). */
  const stored = async (parent: string | null) => {
    await draw();
    return parent === null
      ? drawn.blocks.map((b) => b.id)
      : (drawn.byId.get(parent)?.children ?? []).map((b) => b.id);
  };
  return { account, editor, draw, stored, page: () => drawn };
}

type H = Awaited<ReturnType<typeof harness>>;

/**
 * A page with `body` blocks in the body and tabs of the sizes given. `quick`: each block is added
 * before the page is drawn again (keys pressed faster than the rows come back).
 */
async function build(h: H, body: number, tabs: number[], quick = false) {
  const add = async (...a: Parameters<PageEditor['addBlock']>) => {
    const id = await h.editor.addBlock(...a);
    if (!quick) await h.draw();
    return id;
  };
  for (let n = 0; n < body; n += 1) await add('text', { doc: `b${n}` }, {});
  const tabIds: string[] = [];
  for (const [t, size] of tabs.entries()) {
    const tab = await add('tab', { name: `T${t}` }, {});
    tabIds.push(tab);
    for (let n = 0; n < size; n += 1) await add('text', { doc: `t${t}.${n}` }, { parent: tab });
  }
  await h.draw();
  return tabIds;
}

const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

/** Every container's order, for checking that the ones not touched stay as they were. */
async function everything(h: H, tabs: string[]) {
  const out = new Map<string | null, string[]>();
  out.set(null, await h.stored(null));
  for (const t of tabs) out.set(t, await h.stored(t));
  return out;
}

describe('inserting several blocks in one edit (a paste)', () => {
  it.each(Array.from({ length: 40 }, (_, n) => n + 1))(
    'keeps them together, in order, where they go (case %i)',
    async (caseNo) => {
      const r = rng(caseNo * 7919);
      const h = await harness();
      const tabs = await build(
        h,
        int(r, 0, 5),
        Array.from({ length: int(r, 0, 3) }, () => int(r, 0, 6)),
      );
      const parent = tabs.length && r() < 0.7 ? pick(r, tabs) : null;
      const before = await everything(h, tabs);
      const old = before.get(parent)!;
      const at = int(r, 0, old.length);
      const n = int(r, 2, 8);
      // As RichText's paste: index at, at + 1, ...; the page is not drawn again in between.
      const added = await h.editor.transaction(async (tx) => {
        const out: string[] = [];
        for (let k = 0; k < n; k += 1) {
          out.push(await tx.addBlock('text', { doc: `p${k}` }, { parent, index: at + k }));
        }
        return out;
      });
      const after = await everything(h, tabs);
      expect(after.get(parent)).toEqual([...old.slice(0, at), ...added, ...old.slice(at)]);
      for (const [c, ids] of before) if (c !== parent) expect(after.get(c)).toEqual(ids);
      // One undo step takes the whole paste back.
      await h.editor.undo();
      expect(await everything(h, tabs)).toEqual(before);
    },
  );

  it.each(Array.from({ length: 25 }, (_, n) => n + 1))(
    'keeps order against the view the UI passes, hidden blocks keeping their places (case %i)',
    async (caseNo) => {
      {
        const r = rng(caseNo * 104729);
        const h = await harness();
        const tabs = await build(h, int(r, 2, 7), [int(r, 2, 7)]);
        const parent = r() < 0.5 ? tabs[0] : null;
        const old = await h.stored(parent);
        const hidden = new Set(old.filter(() => r() < 0.3));
        const view = old.filter((id) => !hidden.has(id));
        const at = int(r, 0, view.length);
        const n = int(r, 2, 6);
        const added = await h.editor.transaction(async (tx) => {
          const out: string[] = [];
          for (let k = 0; k < n; k += 1) {
            out.push(await tx.addBlock('text', {}, { parent, index: at + k }, view));
          }
          return out;
        });
        const now = await h.stored(parent);
        // In the view: the new blocks together, in order, at `at`.
        expect(now.filter((id) => !hidden.has(id))).toEqual([
          ...view.slice(0, at),
          ...added,
          ...view.slice(at),
        ]);
        // The old blocks, hidden ones included, keep their order.
        expect(now.filter((id) => !added.includes(id))).toEqual(old);
      }
    },
  );
});

describe('edits that queue behind each other before the page is drawn again', () => {
  it('puts a second paste right where it is asked, not among the first one’s blocks', async () => {
    const h = await harness();
    await build(h, 3, []);
    const [a, b, c] = await h.stored(null);
    const paste = (doc: string) =>
      h.editor.transaction(async (tx) => [
        await tx.addBlock('text', { doc: `${doc}1` }, { index: 1 }),
        await tx.addBlock('text', { doc: `${doc}2` }, { index: 2 }),
        await tx.addBlock('text', { doc: `${doc}3` }, { index: 3 }),
      ]);
    // ⌘V twice before the rows come back: both pastes see the page [a, b, c].
    const [first, second] = await Promise.all([paste('x'), paste('y')]);
    const now = await h.stored(null);
    expect(now).toHaveLength(9);
    expect(now.filter((id) => first.includes(id))).toEqual(first);
    expect(now.filter((id) => second.includes(id))).toEqual(second);
    // Each paste stays in one piece, and the old blocks keep their order.
    const run = (ids: string[]) => now.indexOf(ids.at(-1)!) - now.indexOf(ids[0]);
    expect(run(first)).toBe(2);
    expect(run(second)).toBe(2);
    expect(now.filter((id) => [a, b, c].includes(id))).toEqual([a, b, c]);
  });

  it('gives blocks added one after another distinct keys at the end', async () => {
    const h = await harness();
    await build(h, 2, []);
    const added = await Promise.all(
      Array.from({ length: 5 }, (_, k) => h.editor.addBlock('text', { doc: `n${k}` }, {})),
    );
    await h.draw();
    const keys = h.page().blocks.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect((await h.stored(null)).slice(2)).toEqual(added);
  });
});

describe('splitting, merging and deleting several blocks in one edit', () => {
  it('splits a block several times in one edit, each new block after the last', async () => {
    const h = await harness();
    await build(h, 4, []);
    const old = await h.stored(null);
    const made = await h.editor.transaction(async (tx) => {
      const one = await tx.splitText(old[1], 'a', 'b');
      const two = await tx.splitText(one, 'b', 'c');
      const three = await tx.splitText(two, 'c', 'd');
      return [one, two, three];
    });
    expect(await h.stored(null)).toEqual([old[0], old[1], ...made, old[2], old[3]]);
  });

  it.each(Array.from({ length: 20 }, (_, n) => n + 1))(
    'deletes several blocks in one edit and one undo puts them back (case %i)',
    async (caseNo) => {
      {
        const r = rng(caseNo * 31337);
        const h = await harness();
        // Half the pages were typed fast (each block added before the page was drawn again): their
        // keys must not tie, or the blocks written again under new ids sort after the others.
        const tabs = await build(h, int(r, 3, 8), [int(r, 0, 5)], caseNo % 2 === 0);
        const before = await everything(h, tabs);
        const old = before.get(null)!;
        const gone = old.filter(() => r() < 0.5);
        if (!gone.length) gone.push(old[0]);
        await h.editor.transaction(async (tx) => {
          for (const id of gone) await tx.deleteBlock(id);
        });
        expect(await h.stored(null)).toEqual(old.filter((id) => !gone.includes(id)));
        await h.editor.undo();
        // Undone deletes are written again under new ids (editor.resolve follows them).
        const back = await h.stored(null);
        expect(back.length).toBe(old.length);
        expect(old.map((id) => h.editor.resolve(id))).toEqual(back);
        expect(await h.stored(tabs[0] ?? null)).toEqual(tabs[0] ? before.get(tabs[0]) : back);
      }
    },
  );

  it('inserts where blocks were deleted earlier in the same edit (a slash pick on an empty line)', async () => {
    const h = await harness();
    await build(h, 4, []);
    const old = await h.stored(null);
    // A block added at the top, one deleted, then one more at index 2 of what is left.
    const made = await h.editor.transaction(async (tx) => {
      const x = await tx.addBlock('divider', {}, { index: 0 });
      await tx.deleteBlock(old[2]);
      const y = await tx.addBlock('text', {}, { index: 2 });
      return [x, y];
    });
    expect(await h.stored(null)).toEqual([made[0], old[0], made[1], old[1], old[3]]);
  });
});

describe('Enter and Backspace with nested and empty items (E2, E3)', () => {
  const para = (text: string) => ({
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
  });

  it('continues a nested item at its depth, and Backspace moves it out a level first', async () => {
    const h = await harness();
    const a = await h.editor.addBlock('text', { style: 'bullet', doc: para('Kitchen') }, {});
    await h.draw();
    const b = await h.editor.addBlock(
      'text',
      { style: 'bullet', indent: 2, doc: para('Pipes') },
      {},
    );
    await h.draw();
    const c = await h.editor.splitText(b, para('Pipes'), para('Valves'));
    await h.draw();
    expect(h.page().byId.get(c)!.props).toMatchObject({ style: 'bullet', indent: 2 });
    expect(await h.editor.mergeText(c)).toEqual({ into: c, offset: 0 });
    await h.draw();
    expect(h.page().byId.get(c)!.props.indent).toBe(1);
    await h.editor.mergeText(c);
    await h.draw();
    expect(h.page().byId.get(c)!.props).toMatchObject({ style: 'bullet' });
    expect(h.page().byId.get(c)!.props.indent).toBeUndefined();
    // At the top a list item turns into body text, then joins the line above.
    await h.editor.mergeText(c);
    expect(await h.editor.mergeText(c)).toEqual({ into: b, offset: 5 });
    expect(await h.stored(null)).toEqual([a, b]);
  });

  // Round 2 (2026-11-29): an empty nested item was deleted on the first Backspace, so it never
  // moved out a level as Notion and Google Docs do. Nested, empty or not, it outdents first.
  it('moves an empty nested item out a level on Backspace before it goes, one level a press', async () => {
    const h = await harness();
    const a = await h.editor.addBlock('text', { style: 'bullet', doc: para('Kitchen') }, {});
    await h.draw();
    const b = await h.editor.addBlock('text', { style: 'bullet', indent: 2, doc: para('') }, {});
    await h.draw();
    const c = await h.editor.addBlock('text', { doc: para('After') }, {});
    await h.draw();
    expect(await h.editor.mergeText(b)).toEqual({ into: b, offset: 0 });
    await h.draw();
    expect(h.page().byId.get(b)!.props).toMatchObject({ style: 'bullet', indent: 1 });
    expect(await h.editor.mergeText(b)).toEqual({ into: b, offset: 0 });
    await h.draw();
    expect(h.page().byId.get(b)!.props).toMatchObject({ style: 'bullet' });
    expect(h.page().byId.get(b)!.props.indent).toBeUndefined();
    expect(await h.stored(null)).toEqual([a, b, c]);
    // At the top level an empty item goes as before, the caret at the end of the line above.
    expect(await h.editor.mergeText(b)).toEqual({ into: a, offset: 7 });
    expect(await h.stored(null)).toEqual([a, c]);
    // Each press is one undo step: undo brings the empty item back at the top level.
    await h.editor.undo();
    await h.draw();
    expect((await h.stored(null)).length).toBe(3);
  });

  it('moves a nested item with text out a level on Backspace at its start, keeping its text', async () => {
    const h = await harness();
    await h.editor.addBlock('text', { style: 'todo', checked: false, doc: para('Pantry') }, {});
    await h.draw();
    const b = await h.editor.addBlock(
      'text',
      { style: 'todo', checked: true, indent: 1, doc: para('Oats') },
      {},
    );
    await h.draw();
    expect(await h.editor.mergeText(b)).toEqual({ into: b, offset: 0 });
    await h.draw();
    expect(h.page().byId.get(b)!.props).toMatchObject({ style: 'todo', checked: true });
    expect(h.page().byId.get(b)!.props.indent).toBeUndefined();
  });

  it('deletes an empty block on Backspace, whatever its style, the caret at the end above', async () => {
    const h = await harness();
    const a = await h.editor.addBlock('text', { doc: para('Pantry') }, {});
    await h.draw();
    const b = await h.editor.addBlock('text', { style: 'todo', checked: false, doc: para('') }, {});
    await h.draw();
    expect(await h.editor.mergeText(b)).toEqual({ into: a, offset: 6 });
    expect(await h.stored(null)).toEqual([a]);
    // An empty first line has nothing above to go to: it only leaves its style.
    const first = await h.editor.addBlock('text', { style: 'bullet', doc: para('') }, { index: 0 });
    expect(await h.editor.mergeText(first)).toEqual({ into: first, offset: 0 });
    expect(await h.stored(null)).toEqual([first, a]);
  });

  it('numbers a nested list on its own and does not restart its parent’s count', async () => {
    const h = await harness();
    const add = async (props: Record<string, unknown>) => {
      const id = await h.editor.addBlock('text', { doc: para('x'), ...props }, {});
      await h.draw();
      return id;
    };
    const one = await add({ style: 'number' });
    const sub1 = await add({ style: 'number', indent: 1 });
    const sub2 = await add({ style: 'number', indent: 1 });
    const bullet = await add({ style: 'bullet', indent: 1 });
    const two = await add({ style: 'number' });
    await add({});
    const again = await add({ style: 'number' });
    const n = h.page().numbers;
    expect([one, sub1, sub2, two, again].map((id) => n.get(id))).toEqual([1, 1, 2, 2, 1]);
    expect(n.has(bullet)).toBe(false);
  });
});

describe('placing by neighbour, not by index (P8, 2026-11-29 audit)', () => {
  it('puts a block right after or before the sibling named, whatever the index says', async () => {
    const h = await harness();
    await build(h, 4, []);
    const [a, b, c, d] = await h.stored(null);
    // A stale index (0) loses to the neighbour named.
    const x = await h.editor.addBlock('text', {}, { index: 0, after: c });
    const y = await h.editor.addBlock('text', {}, { index: 99, before: b });
    expect(await h.stored(null)).toEqual([a, y, b, c, x, d]);
    // A chain of inserts, each after the one before, as a paste does.
    const made = await h.editor.transaction(async (tx) => {
      let prev = a;
      const out: string[] = [];
      for (let k = 0; k < 4; k += 1) {
        prev = await tx.addBlock('text', { doc: `p${k}` }, { after: prev });
        out.push(prev);
      }
      return out;
    });
    expect(await h.stored(null)).toEqual([a, ...made, y, b, c, x, d]);
    // A neighbour that is gone falls back to the index.
    await h.editor.deleteBlock(d);
    const z = await h.editor.addBlock('text', {}, { index: 0, after: d });
    expect((await h.stored(null))[0]).toBe(z);
  });
});

describe('review fixes (2026-11-29)', () => {
  /** A container holding blocks whose keys tie, as the user's "Bottom Closet" tab: V, then l×n. */
  async function tied(h: H, n: number) {
    const tab = await h.editor.addBlock('tab', { name: 'Bottom Closet' }, {});
    await h.draw();
    const head = await h.editor.addBlock('text', { doc: 'Closet' }, { parent: tab });
    const ids: string[] = [];
    for (let k = 0; k < n; k += 1) {
      ids.push(await h.editor.addBlock('text', { doc: `item ${k}` }, { parent: tab }));
      await h.draw();
    }
    // The old paste wrote one key for every line.
    for (const id of ids) await h.account.write('page_blocks', id, { sort_key: 'l' });
    await h.account.write('page_blocks', head, { sort_key: 'V' });
    await h.draw();
    return { tab, head, ids };
  }

  it('shows tied blocks in the order they were made, and an edit there keeps it, writing only them', async () => {
    const h = await harness();
    const { tab, head, ids } = await tied(h, 8);
    // Ids grow as a device makes them (uuid7 is monotonic), so a tie shows in paste order.
    expect(await h.stored(tab)).toEqual([head, ...ids]);
    const writes: string[] = [];
    const write = h.account.write.bind(h.account);
    h.account.write = (entity, id, fields) => {
      if (entity === 'page_blocks') writes.push(id);
      return write(entity, id, fields);
    };
    // A line added after the third item.
    const added = await h.editor.addBlock('text', { doc: 'new' }, { parent: tab, after: ids[2] });
    h.account.write = write;
    expect(await h.stored(tab)).toEqual([head, ...ids.slice(0, 3), added, ...ids.slice(3)]);
    const keys = h
      .page()
      .byId.get(tab)!
      .children.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
    // The head and the first of the tie keep their keys; the rest of the tie and the new line
    // are written, nothing else.
    expect(writes).not.toContain(head);
    expect(writes).not.toContain(ids[0]);
    expect(new Set(writes)).toEqual(new Set([...ids.slice(1), added]));
    // One undo puts the keys back as they were, ties and all.
    await h.editor.undo();
    await h.draw();
    expect(await h.stored(tab)).toEqual([head, ...ids]);
    expect(h.page().byId.get(ids[5])!.key).toBe('l');
  });

  it('leaves out a block the view still shows after it went or moved, and counts the index without it', async () => {
    const h = await harness();
    const tabs = await build(h, 5, [2]);
    const [a, b, c, d, e] = await h.stored(null);
    const view = [a, b, c, d, e];
    // Since the view was drawn: b was deleted and c moved to the tab.
    await h.editor.deleteBlock(b);
    await h.editor.moveBlock(c, { parent: tabs[0], index: 0 });
    await h.draw();
    const inTab = await h.stored(tabs[0]);
    const cKey = h.page().byId.get(c)!.key;
    // Index 3 of the view without e ([a, b, c, d]) is "before d". Counted in the live list
    // ([a, d]) it would clamp to the end; shifted by the two blocks gone before it, it is 1.
    await h.editor.moveBlock(e, { index: 3 }, view);
    expect(await h.stored(null)).toEqual([a, e, d]);
    expect(await h.stored(tabs[0])).toEqual(inTab);
    expect(h.page().byId.get(c)!.key).toBe(cKey);
  });

  it('places thousands of pasted blocks in one go, with short distinct keys and no renumbering', async () => {
    const h = await harness();
    await build(h, 3, []);
    const [a, b, c] = await h.stored(null);
    let writes = 0;
    const write = h.account.write.bind(h.account);
    h.account.write = (entity, id, fields) => {
      writes += 1;
      return write(entity, id, fields);
    };
    const started = performance.now();
    const ids = await h.editor.addBlocks(
      Array.from({ length: 3000 }, (_, n) => ({ kind: 'text' as const, props: { doc: `l${n}` } })),
      { after: a },
    );
    const took = performance.now() - started;
    h.account.write = write;
    expect(await h.stored(null)).toEqual([a, ...ids, b, c]);
    const keys = h.page().blocks.map((x) => x.key!);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(4);
    // One create per block; none of the old blocks re-keyed.
    expect(writes).toBe(3000);
    expect(took).toBeLessThan(20_000);
  }, 60_000);

  it('undoes and redoes a paste: the same order and keys, the ids followed by resolve', async () => {
    const h = await harness();
    await build(h, 4, []);
    const old = await h.stored(null);
    const pasted = await h.editor.transaction((tx) =>
      tx.addBlocks(
        ['one', 'two', 'three', 'four'].map((t) => ({ kind: 'text' as const, props: { doc: t } })),
        { after: old[1] },
      ),
    );
    const order = await h.stored(null);
    const keys = h.page().blocks.map((x) => x.key);
    await h.editor.undo();
    expect(await h.stored(null)).toEqual(old);
    await h.editor.redo();
    const again = await h.stored(null);
    // Rows are not restored (02 §7): the redone blocks have new ids, which resolve() follows.
    expect(again).toEqual(order.map((id) => h.editor.resolve(id)));
    expect(h.page().blocks.map((x) => x.key)).toEqual(keys);
    expect(pasted.map((id) => h.page().byId.get(h.editor.resolve(id))!.props.doc)).toEqual([
      'one',
      'two',
      'three',
      'four',
    ]);
  });
});

// Round 2 review (2026-11-29, journey 6b): lines on one key (the user's "Bottom Closet" tab has 8
// bullets on one) came back in reverse order after "Move into notebook" and ⌘Z. A deleted block
// comes back under a new id (rows are not restored, 02 §7), ties show in id order, and an undo
// brings a multi-block delete back last first. Any undo or redo that brings blocks back or puts
// keys back keeps the order as it was, ties and all. Property-style: seeded random pages with runs
// of tied keys, one multi-block edit, then undo, redo and undo again.
describe('undo and redo keep tied blocks in their order', () => {
  /** A container's blocks as shown: each by its text (ids change on undo), a notebook by kind. */
  const shown = (h: H, parent: string | null) =>
    (parent === null ? h.page().blocks : (h.page().byId.get(parent)?.children ?? [])).map((b) =>
      typeof b.props.doc === 'string' ? b.props.doc : b.kind,
    );

  /** `n` lines in `parent`, made in order, then given runs of tied keys in that order. */
  async function lines(h: H, r: () => number, parent: string | null, label: string) {
    const ids: string[] = [];
    const n = int(r, 3, 9);
    for (let k = 0; k < n; k += 1) {
      ids.push(await h.editor.addBlock('text', { doc: `${label}${k}` }, parent ? { parent } : {}));
      await h.draw();
    }
    // As old pastes left them: runs of 1 to 4 lines on one key, ascending run by run.
    const keys = sequence('V', n);
    let run = 0;
    for (let at = 0; at < n; run += 1) {
      const size = int(r, 1, 4);
      for (const id of ids.slice(at, at + size))
        await h.account.write('page_blocks', id, { sort_key: keys[run] });
      at += size;
    }
    await h.draw();
    return ids;
  }

  const notebookDeps = (h: H) => ({
    editor: h.editor,
    account: h.account,
    organize: new Organizer(h.account),
    collectionId: C,
    page: h.page,
    settle: h.draw,
  });

  /** A random subset of `ids` of at least two, in a random order (as an edit may take them). */
  function some(r: () => number, ids: readonly string[]) {
    const out = ids.filter(() => r() < 0.6);
    for (const id of ids) if (out.length < 2 && !out.includes(id)) out.push(id);
    return out.sort(() => r() - 0.5);
  }

  for (let c = 0; c < 24; c += 1) {
    const kind = (['delete', 'move', 'notebook'] as const)[c % 3];
    it(`case ${c}: ${kind} of tied lines, then undo, redo and undo`, async () => {
      const r = rng(1000 + c);
      const h = await harness();
      const tab = await h.editor.addBlock('tab', { name: 'Bottom Closet' }, {});
      await h.draw();
      const body = await lines(h, r, null, 'b');
      const inTab = await lines(h, r, tab, 't');
      const [from, ids] = r() < 0.5 ? [tab, inTab] : [null, body];
      const picked = some(r, ids);
      const before = { body: shown(h, null), tab: shown(h, tab) };

      if (kind === 'delete') {
        await h.editor.transaction(async (tx) => {
          for (const id of picked) await tx.deleteBlock(id);
        });
      } else if (kind === 'move') {
        const to = from === tab ? null : tab;
        await h.editor.transaction(async (tx) => {
          for (const id of picked) await tx.moveBlock(id, { parent: to });
        });
      } else {
        await moveTextIntoNotebook(notebookDeps(h), picked, undefined, null, `move-${c}`);
      }
      await h.draw();
      const after = { body: shown(h, null), tab: shown(h, tab) };
      expect(after).not.toEqual(before);

      // Every other notebook case is undone by its toast's Undo (the same step, by its tag).
      if (kind === 'notebook' && c % 2) expect(await h.editor.undoTagged(`move-${c}`)).toBe(true);
      else expect(await h.editor.undo()).toBe(true);
      await h.draw();
      expect({ body: shown(h, null), tab: shown(h, tab) }).toEqual(before);
      expect(await h.editor.redo()).toBe(true);
      await h.draw();
      expect({ body: shown(h, null), tab: shown(h, tab) }).toEqual(after);
      expect(await h.editor.undo()).toBe(true);
      await h.draw();
      expect({ body: shown(h, null), tab: shown(h, tab) }).toEqual(before);
    }, 30_000);
  }

  for (let c = 0; c < 6; c += 1) {
    it(`two edits in a row: a delete, then lines into a notebook (case ${c}); undone and redone`, async () => {
      const r = rng(2000 + c);
      const h = await harness();
      const tab = await h.editor.addBlock('tab', { name: 'Shelf ideas' }, {});
      await h.draw();
      const ids = await lines(h, r, tab, 't');
      await lines(h, r, null, 'b');
      const states = [{ body: shown(h, null), tab: shown(h, tab) }];
      const first = some(r, ids).slice(0, Math.max(1, ids.length - 2));
      await h.editor.transaction(async (tx) => {
        for (const id of first) await tx.deleteBlock(id);
      });
      await h.draw();
      states.push({ body: shown(h, null), tab: shown(h, tab) });
      const rest = ids.filter((id) => !first.includes(id));
      await moveTextIntoNotebook(notebookDeps(h), some(r, rest));
      await h.draw();
      states.push({ body: shown(h, null), tab: shown(h, tab) });
      for (const want of [states[1], states[0]]) {
        expect(await h.editor.undo()).toBe(true);
        await h.draw();
        expect({ body: shown(h, null), tab: shown(h, tab) }).toEqual(want);
      }
      for (const want of [states[1], states[2]]) {
        expect(await h.editor.redo()).toBe(true);
        await h.draw();
        expect({ body: shown(h, null), tab: shown(h, tab) }).toEqual(want);
      }
    }, 30_000);
  }
});

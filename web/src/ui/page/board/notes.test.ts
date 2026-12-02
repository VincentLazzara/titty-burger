// vitest:board_notes, a board's building blocks (the user, 2026-11-29: "Needs columns. Notes. Make
// it like milanote", "drag select text, edit all of them together. Then easy grouping like add
// group that adds rectangle / glass cell"). Notes are wrapped cards at a fixed width with their
// text laid out left and top; a column is a named frame whose cards stack in the order they sit
// and which grows to hold them; Group puts a glass cell behind two or more elements in a new group
// and Ungroup takes the cell away with the group; the selection's text controls reach every
// selected text and the text inside every selected note or shape; pasted text is one note.
import { describe, expect, it } from 'vitest';
import type { BoardElement } from '@/core/page/board';
import {
  boundTextPosition,
  cellSkeleton,
  COLUMN,
  COLUMN_WIDTH,
  columnSkeleton,
  containerHeight,
  frameAt,
  frameGrounds,
  groupPlan,
  kindOf,
  layoutColumns,
  NOTE,
  noteSkeleton,
  PAPERS,
  pastedNoteText,
  repairScene,
  selectedIds,
  selectionInfo,
  textTargets,
  ungroupPlan,
} from './notes';

let n = 0;
function el(fields: Partial<BoardElement> & { type: string }): BoardElement {
  n += 1;
  return {
    id: `e${n}`,
    version: 1,
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    groupIds: [],
    frameId: null,
    boundElements: null,
    ...fields,
  } as BoardElement;
}

/** A note (its rectangle) with its bound text. */
function noteWith(text: string, at: { x: number; y: number }, height = 80) {
  const card = el({
    type: 'rectangle',
    x: at.x,
    y: at.y,
    width: NOTE.width,
    height,
    strokeWidth: NOTE.ring,
    customData: { kind: 'note' },
  });
  const label = el({
    type: 'text',
    x: at.x + 5,
    y: at.y + 5,
    width: NOTE.width - 10,
    height: height - 10,
    text,
    originalText: text,
    containerId: card.id,
    fontSize: 16,
    fontFamily: 6,
    textAlign: 'left',
  });
  card.boundElements = [{ id: label.id, type: 'text' }];
  return { card, label };
}

describe('a note', () => {
  it('is a rounded card at a fixed width, its text bound inside, laid out left and top', () => {
    const s = noteSkeleton({ x: 10, y: 20 }, 'Pack the hats');
    expect(s).toMatchObject({
      type: 'rectangle',
      x: 10,
      y: 20,
      width: NOTE.width,
      roughness: 0,
      fillStyle: 'solid',
      customData: { kind: 'note' },
      label: { text: 'Pack the hats', textAlign: 'left', verticalAlign: 'top', fontSize: 16 },
    });
    // The paper reaches past the box the text is laid out in: the stroke is the paper's colour.
    expect(s.strokeColor).toBe(PAPERS[0].hex);
    expect(s.backgroundColor).toBe(PAPERS[0].hex);
    expect(s.strokeWidth).toBe(NOTE.ring);
    expect(kindOf(s as unknown as BoardElement)).toBe('note');
  });

  it('takes its least height, or its text and the padding, and only grows other containers', () => {
    const { card } = noteWith('x', { x: 0, y: 0 }, 200);
    expect(containerHeight(card, 20)).toBe(NOTE.minHeight);
    expect(containerHeight(card, 120)).toBe(130);
    const box = el({ type: 'rectangle', height: 200 });
    expect(containerHeight(box, 20)).toBe(200);
    expect(containerHeight(box, 300)).toBe(310);
  });

  it('places its text inside the padding by the text’s alignment', () => {
    const card = el({ type: 'rectangle', x: 100, y: 50, width: 240, height: 100 });
    const text = (textAlign: string, verticalAlign = 'top') =>
      el({ type: 'text', width: 60, height: 20, textAlign, verticalAlign });
    expect(boundTextPosition(card, text('left'))).toEqual({ x: 105, y: 55 });
    expect(boundTextPosition(card, text('center', 'middle'))).toEqual({ x: 190, y: 90 });
    expect(boundTextPosition(card, text('right', 'bottom'))).toEqual({ x: 275, y: 125 });
  });

  it('is what pasted text becomes, whole, with its lines', () => {
    expect(pastedNoteText('Pantry\r\n- oats\r\n- rice\n\n')).toBe('Pantry\n- oats\n- rice');
    expect(pastedNoteText('   \n ')).toBeNull();
    expect(pastedNoteText(undefined)).toBeNull();
  });
});

describe('what the selection’s controls reach', () => {
  it('every selected text, the text of every selected note or shape, and the one being typed', () => {
    const a = noteWith('one', { x: 0, y: 0 });
    const b = noteWith('two', { x: 0, y: 200 });
    const loose = el({ type: 'text', text: 'loose' });
    const typing = el({ type: 'text', text: 'typing' });
    const arrow = el({ type: 'arrow' });
    const els = [a.card, a.label, b.card, b.label, loose, typing, arrow];
    expect(textTargets(els, new Set([a.card.id, loose.id, arrow.id]), typing.id).sort()).toEqual(
      [a.label.id, loose.id, typing.id].sort(),
    );
  });

  it('says what the bar offers: text, paper, ink, grouping, and the font they share', () => {
    const a = noteWith('one', { x: 0, y: 0 });
    const loose = el({ type: 'text', text: 'loose', fontSize: 16, fontFamily: 6 });
    const line = el({ type: 'line' });
    const els = [a.card, a.label, loose, line];
    const info = selectionInfo(els, new Set([a.card.id, a.label.id, loose.id, line.id]));
    // The note counts once (its text is part of it).
    expect(info.count).toBe(3);
    expect(info.texts.sort()).toEqual([a.label.id, loose.id].sort());
    expect(info.papers).toEqual([a.card.id]);
    // A note takes paper, not ink; the line takes ink.
    expect(info.inks).toEqual([line.id]);
    expect(info).toMatchObject({ groupable: true, ungroupable: false, font: 6, size: 16 });
    // Two sizes: no shared size.
    const big = el({ type: 'text', fontSize: 28, fontFamily: 6 });
    expect(selectionInfo([loose, big], new Set([loose.id, big.id])).size).toBeNull();
  });

  it('offers Open for one pinned item, and no grouping for one element or a column', () => {
    const item = el({ type: 'image', customData: { item: 'abc' } });
    expect(selectionInfo([item], new Set([item.id]))).toMatchObject({
      item: 'abc',
      groupable: false,
    });
    const col = el({ type: 'frame', customData: { kind: 'column' } });
    const t = el({ type: 'text' });
    expect(selectionInfo([col, t], new Set([col.id, t.id])).groupable).toBe(false);
  });

  it('reads Excalidraw’s selected ids', () => {
    expect([...selectedIds({ a: true, b: false, c: true })]).toEqual(['a', 'c']);
  });
});

describe('grouping', () => {
  it('groups two or more elements, their bound text with them, in a cell around their box', () => {
    const a = noteWith('one', { x: 0, y: 0 });
    const t = el({ type: 'text', x: 300, y: 100, width: 80, height: 30 });
    const els = [a.card, a.label, t];
    const plan = groupPlan(els, new Set([a.card.id, t.id]))!;
    expect(plan.members).toEqual([a.card.id, a.label.id, t.id]);
    expect(plan.bounds).toEqual({ x: 0, y: 0, width: 380, height: 130 });
    expect(plan.frameId).toBeNull();
    const cell = cellSkeleton(plan.bounds, plan.frameId);
    expect(cell).toMatchObject({
      type: 'rectangle',
      x: -28,
      y: -28,
      width: 436,
      height: 186,
      customData: { kind: 'cell' },
      roughness: 0,
    });
    expect(cell.opacity as number).toBeLessThan(100);
    // One element: nothing to group.
    expect(groupPlan(els, new Set([t.id]))).toBeNull();
    expect(plan.group).toBeNull();
  });

  it('gives one of Excalidraw’s own groups its cell (⌘G does the same whatever made the group), once', () => {
    const g1 = el({ type: 'text', groupIds: ['g'] });
    const g2 = el({ type: 'text', groupIds: ['g'], y: 60 });
    const bare = groupPlan([g1, g2], new Set([g1.id, g2.id]))!;
    expect(bare.group).toBe('g');
    expect(selectionInfo([g1, g2], new Set([g1.id, g2.id]))).toMatchObject({
      groupable: true,
      ungroupable: true,
    });
    // With its cell: grouped already, nothing more to group.
    const cell = el({ type: 'rectangle', groupIds: ['g'], customData: { kind: 'cell' } });
    expect(groupPlan([cell, g1, g2], new Set([cell.id, g1.id, g2.id]))).toBeNull();
  });

  it('keeps the cell in the frame its members share, whatever their bound text says', () => {
    const a = el({ type: 'text', frameId: 'col' });
    const b = el({ type: 'text', frameId: 'col', y: 60 });
    expect(groupPlan([a, b], new Set([a.id, b.id]))!.frameId).toBe('col');
    // A note dropped into a column: Excalidraw sets the card's frame, not its text's.
    const n = noteWith('in the column', { x: 0, y: 200 });
    n.card.frameId = 'col';
    expect(groupPlan([a, n.card, n.label], new Set([a.id, n.card.id]))!.frameId).toBe('col');
  });

  it('ungroups the selected group: the cell goes, the members leave the group', () => {
    const cell = el({ type: 'rectangle', groupIds: ['g'], customData: { kind: 'cell' } });
    const a = el({ type: 'text', groupIds: ['inner', 'g'] });
    const b = el({ type: 'text', groupIds: ['g'] });
    const other = el({ type: 'text', groupIds: ['h'] });
    const els = [cell, a, b, other];
    const plan = ungroupPlan(els, new Set([cell.id, a.id, b.id]), { g: true })!;
    expect(plan.remove).toEqual([cell.id]);
    expect(Object.fromEntries(plan.strip)).toEqual({ [a.id]: ['inner'], [b.id]: [] });
    // Without Excalidraw's selected group: the outermost group they all share.
    expect(ungroupPlan(els, new Set([a.id, b.id]))!.groups).toEqual(['g']);
    // Nothing grouped: nothing to do.
    expect(ungroupPlan([other], new Set([other.id]), {})!.groups).toEqual(['h']);
    const free = el({ type: 'text' });
    expect(ungroupPlan([free], new Set([free.id]))).toBeNull();
  });
});

describe('a column', () => {
  it('is a named frame one note wide', () => {
    const s = columnSkeleton({ x: 40, y: 60 }, 'Beach');
    expect(s).toMatchObject({
      type: 'frame',
      x: 40,
      y: 60,
      width: COLUMN_WIDTH,
      height: COLUMN.minHeight,
      name: 'Beach',
      customData: { kind: 'column' },
    });
  });

  it('stacks its cards top to bottom in the order they sit, their text with them, and grows', () => {
    const col = el({
      type: 'frame',
      x: 100,
      y: 100,
      width: COLUMN_WIDTH,
      height: COLUMN.minHeight,
      customData: { kind: 'column' },
    });
    // Dropped anywhere in the column: the lower one first in the list.
    const low = noteWith('second', { x: 140, y: 260 }, 90);
    const high = noteWith('first', { x: 110, y: 150 }, 70);
    for (const e of [low.card, low.label, high.card, high.label]) e.frameId = col.id;
    const outside = noteWith('elsewhere', { x: 600, y: 0 });
    const moves = layoutColumns([col, low.card, low.label, high.card, high.label, outside.card]);
    const at = Object.fromEntries(moves.map(({ id, ...rest }) => [id, rest]));
    const ring = NOTE.ring / 2;
    const x = 100 + COLUMN.pad + ring;
    expect(at[high.card.id]).toEqual({ x, y: 100 + COLUMN.pad + ring });
    // The text moves by what its card moved.
    expect(at[high.label.id]).toEqual({
      x: Number(high.label.x) + (x - 110),
      y: Number(high.label.y) + (100 + COLUMN.pad + ring - 150),
    });
    const secondTop = 100 + COLUMN.pad + ring + 70 + ring + COLUMN.gap + ring;
    expect(at[low.card.id]).toEqual({ x, y: secondTop });
    // The column holds both, with its padding under the last.
    expect(at[col.id]).toEqual({ height: secondTop + 90 + ring + COLUMN.pad - 100 });
    expect(at[outside.card.id]).toBeUndefined();
  });

  it('moves nothing when the cards already stack, and keeps its least height when empty', () => {
    const col = el({
      type: 'frame',
      x: 0,
      y: 0,
      width: COLUMN_WIDTH,
      height: 400,
      customData: { kind: 'column' },
    });
    expect(layoutColumns([col])).toEqual([{ id: col.id, height: COLUMN.minHeight }]);
    const ring = NOTE.ring / 2;
    const a = noteWith('a', { x: COLUMN.pad + ring, y: COLUMN.pad + ring }, 64);
    a.card.frameId = a.label.frameId = col.id;
    const fitted = { ...col, height: Math.max(COLUMN.minHeight, COLUMN.pad * 2 + 64 + ring * 2) };
    expect(layoutColumns([fitted, a.card, a.label])).toEqual([]);
  });

  it('takes a note placed inside it, and its ground is drawn under the canvas', () => {
    const col = el({
      type: 'frame',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      customData: { kind: 'column' },
    });
    const plain = el({ type: 'frame', x: 500, y: 0, width: 100, height: 100 });
    const gone = el({ type: 'frame', x: 0, y: 0, width: 999, height: 999, isDeleted: true });
    const els = [col, plain, gone];
    expect(frameAt(els, { x: 150, y: 100 })).toBe(col.id);
    expect(frameAt(els, { x: 550, y: 50 })).toBe(plain.id);
    expect(frameAt(els, { x: 400, y: 50 })).toBeNull();
    expect(frameGrounds(els)).toEqual([
      { id: col.id, x: 0, y: 0, width: 300, height: 200, column: true },
      { id: plain.id, x: 500, y: 0, width: 100, height: 100, column: false },
    ]);
  });

  it('stacks a group in it (a glass cell and what it holds) as one card, by the group’s box', () => {
    const col = el({
      type: 'frame',
      x: 0,
      y: 0,
      width: COLUMN_WIDTH,
      height: COLUMN.minHeight,
      customData: { kind: 'column' },
    });
    const a = noteWith('first', { x: 40, y: 300 }, 64);
    const cell = el({
      type: 'rectangle',
      x: 20,
      y: 80,
      width: 200,
      height: 120,
      groupIds: ['g'],
      customData: { kind: 'cell' },
    });
    const t1 = el({ type: 'text', x: 48, y: 108, width: 80, height: 30, groupIds: ['g'] });
    const t2 = el({ type: 'text', x: 48, y: 150, width: 80, height: 30, groupIds: ['g'] });
    for (const e of [a.card, a.label, cell, t1, t2]) e.frameId = col.id;
    const moves = layoutColumns([col, a.card, a.label, cell, t1, t2]);
    const at = Object.fromEntries(moves.map(({ id, ...rest }) => [id, rest]));
    // The group sits higher, so it comes first: its box (the cell) at the column's padding, and
    // every member moved by the same amount.
    const dx = COLUMN.pad - 20;
    const dy = COLUMN.pad - 80;
    expect(at[cell.id]).toEqual({ x: 20 + dx, y: 80 + dy });
    expect(at[t1.id]).toEqual({ x: 48 + dx, y: 108 + dy });
    expect(at[t2.id]).toEqual({ x: 48 + dx, y: 150 + dy });
    // The note goes under the whole group.
    const ring = NOTE.ring / 2;
    expect(at[a.card.id]).toEqual({
      x: COLUMN.pad + ring,
      y: COLUMN.pad + 120 + COLUMN.gap + ring,
    });
  });

  it('leaves a frame that is not a column alone', () => {
    const frame = el({ type: 'frame', height: 999 });
    const t = el({ type: 'text', frameId: frame.id, y: 500 });
    expect(layoutColumns([frame, t])).toEqual([]);
  });
});

describe('a merge repaired', () => {
  it('takes an element out of a frame deleted under it, and unbinds a text from a deleted card', () => {
    const frame = el({ type: 'frame', isDeleted: true });
    const inIt = el({ type: 'text', frameId: frame.id });
    const card = el({ type: 'rectangle', isDeleted: true });
    const orphan = el({ type: 'text', containerId: card.id, text: 'typed meanwhile' });
    const fixed = Object.fromEntries(
      repairScene([frame, inIt, card, orphan]).map((e) => [e.id, e]),
    );
    expect(fixed[inIt.id].frameId).toBeNull();
    // The text stays (a conflicting edit is never dropped), unbound.
    expect(fixed[orphan.id]).toMatchObject({ containerId: null, text: 'typed meanwhile' });
  });

  it('puts a note’s text back on its card, the card tall enough, and the card’s list right', () => {
    const a = noteWith('grew elsewhere', { x: 0, y: 0 }, 64);
    // Another browser moved the card; this one's text (and its new height) won its own merge.
    a.card.x = 300;
    a.label.height = 120;
    const stale = el({ type: 'text', isDeleted: true });
    a.card.boundElements = [{ id: stale.id, type: 'text' }];
    const fixed = Object.fromEntries(repairScene([a.card, a.label, stale]).map((e) => [e.id, e]));
    expect(fixed[a.card.id]).toMatchObject({
      height: 130,
      boundElements: [{ id: a.label.id, type: 'text' }],
    });
    expect(fixed[a.label.id]).toMatchObject({ x: 305, y: 5 });
  });

  it('changes nothing in a whole scene', () => {
    const a = noteWith('fine', { x: 0, y: 0 }, 64);
    const col = el({ type: 'frame', customData: { kind: 'column' } });
    a.card.frameId = a.label.frameId = col.id;
    expect(repairScene([col, a.card, a.label])).toEqual([]);
  });
});

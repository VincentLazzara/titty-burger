// @vitest-environment jsdom
// vitest:sketch_block (WP-10.25, R-32, R-33, ADR-0017): strokes record, undo and redo, the eraser
// removes what it touches and the height stays within 160–640 px; Done saves a PNG (`sketch`) and
// the strokes JSON (`sketch_data`) as assets of the item and writes the sketch's line; editing a
// sketch saves new assets and rewrites only its line.
import 'fake-indexeddb/auto';
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addStroke,
  canRedo,
  canUndo,
  erase,
  newSketch,
  parseSketch,
  redo,
  resize,
  sketchJson,
  undo,
  type SketchData,
} from '@/core/notes/sketch';
import { offlineAccount } from '@/test/account';
import { SketchPad } from './SketchPad';
import { mountNotebook, noteItem, stubLayout, type } from './test_kit';

const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

beforeEach(() => {
  stubLayout();
  // jsdom draws nothing: a 2D context that records fills, and a PNG of fixed bytes.
  vi.stubGlobal(
    'Path2D',
    class {
      constructor(readonly d: string) {}
    },
  );
  const ctx = { save() {}, restore() {}, scale() {}, fill: vi.fn(), globalAlpha: 1, fillStyle: '' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (done) {
    done(new Blob([new Uint8Array(PNG)], { type: 'image/png' }));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sketch strokes', () => {
  it('record, undo and redo, and the eraser removes what it touches as one step', () => {
    let s = newSketch(640);
    expect(s.data).toMatchObject({ v: 1, width: 640, height: 320, strokes: [] });
    s = addStroke(s, {
      tool: 'pen',
      ink: 'ink',
      points: [
        [10, 10, 0.5],
        [40, 40, 0.5],
      ],
    });
    s = addStroke(s, {
      tool: 'marker',
      ink: 'red',
      points: [
        [200, 10, 0.5],
        [220, 30, 0.5],
      ],
    });
    expect(s.data.strokes).toHaveLength(2);
    s = undo(s);
    expect(s.data.strokes).toHaveLength(1);
    expect(canRedo(s)).toBe(true);
    s = redo(s);
    expect(s.data.strokes).toHaveLength(2);
    s = erase(s, [[25, 25]]);
    expect(s.data.strokes.map((x) => x.tool)).toEqual(['marker']);
    s = undo(s);
    expect(s.data.strokes).toHaveLength(2);
    expect(canUndo(newSketch(10))).toBe(false);
  });

  it('keep the height between 160 and 640 px, and read back what they wrote', () => {
    const s = resize(newSketch(500), 9999);
    expect(s.data.height).toBe(640);
    expect(resize(s, 3).data.height).toBe(160);
    expect(parseSketch(sketchJson(s.data))).toEqual(s.data);
    expect(parseSketch('{"v":2}')).toBeNull();
    expect(parseSketch('not json')).toBeNull();
  });
});

/** Draws one stroke on the pad's surface. */
function draw(surface: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(surface, {
    pointerId: 1,
    clientX: (from[0] + to[0]) / 2,
    clientY: (from[1] + to[1]) / 2,
  });
  fireEvent.pointerMove(surface, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(surface, { pointerId: 1 });
}

const surface = () => document.querySelector('.nb-pad-surface')!;
const strokes = () => Number(surface().getAttribute('data-strokes'));

describe('the drawing pad', () => {
  it('draws with the pen, undoes and redoes with the keyboard, and hands the strokes to Done', async () => {
    const onDone = vi.fn();
    render(<SketchPad initial={null} onDone={onDone} onCancel={vi.fn()} />);
    draw(surface(), [10, 10], [60, 50]);
    draw(surface(), [100, 20], [140, 90]);
    expect(strokes()).toBe(2);
    expect(document.querySelectorAll('path[data-stroke="pen"]')).toHaveLength(2);
    const pad = document.querySelector('[data-sketch-pad]')!;
    fireEvent.keyDown(pad, { key: 'z', metaKey: true, ctrlKey: true });
    expect(strokes()).toBe(1);
    fireEvent.keyDown(pad, { key: 'z', metaKey: true, ctrlKey: true, shiftKey: true });
    expect(strokes()).toBe(2);
    fireEvent.click(screen.getByRole('radio', { name: /Marker/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
    draw(surface(), [10, 200], [300, 200]);
    expect(document.querySelectorAll('path[data-stroke="marker"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: /Eraser/ }));
    draw(surface(), [55, 45], [56, 46]);
    expect(strokes()).toBe(2);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Done' })));
    const data = onDone.mock.calls[0][0] as SketchData;
    expect(data.strokes.map((s) => `${s.tool}:${s.ink}`)).toEqual(['pen:ink', 'marker:red']);
    expect(data.height).toBe(320);
  });

  it('resizes by its edge from the keyboard, within 160 to 640 px', () => {
    render(<SketchPad initial={null} onDone={vi.fn()} onCancel={vi.fn()} />);
    const edge = screen.getByRole('separator', { name: 'Sketch height' });
    for (let i = 0; i < 30; i++) fireEvent.keyDown(edge, { key: 'ArrowDown', shiftKey: true });
    expect(edge.getAttribute('aria-valuenow')).toBe('640');
    for (let i = 0; i < 30; i++) fireEvent.keyDown(edge, { key: 'ArrowUp', shiftKey: true });
    expect(edge.getAttribute('aria-valuenow')).toBe('160');
  });
});

describe('a sketch in a note', () => {
  async function setup(body: string, rows: Row[] = []) {
    const { account } = await offlineAccount(uuid7());
    const id = uuid7();
    const editNote = vi.fn<(id: string, body: string) => Promise<string>>(async () => 'rev');
    const assets = new Map([[id, rows]]);
    const nb = mountNotebook(noteItem(id, body), {
      app: {
        account: Object.assign(account, { editNote }),
        library: { assets, devices: new Map() },
      },
    });
    return { ...nb, account, id, editNote, assets };
  }

  const itemAssets = async (
    account: Awaited<ReturnType<typeof offlineAccount>>['account'],
    id: string,
  ) => (await account.store.rows('assets')).filter((a) => a.item_id === id);

  it('Done saves the PNG and the strokes and writes the reference line', async () => {
    const { editor, account, id, editNote } = await setup('Garden');
    const ed = editor();
    act(() => void ed.commands.setTextSelection(ed.state.doc.content.size - 1));
    act(() => void ed.commands.splitBlock());
    type(ed, '/sketch');
    await act(async () => void fireEvent.keyDown(ed.view.dom, { key: 'Enter' }));
    expect(surface()).toBeTruthy();
    draw(surface(), [10, 10], [80, 60]);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Done' })));
    await vi.waitFor(async () => expect(await itemAssets(account, id)).toHaveLength(2));
    const rows = await itemAssets(account, id);
    const png = rows.find((r) => r.role === 'sketch')!;
    const json = rows.find((r) => r.role === 'sketch_data')!;
    expect(png).toMatchObject({ bucket: 'derived', mime: 'image/png' });
    expect(json).toMatchObject({ bucket: 'derived', mime: 'application/json' });
    expect([...((await account.store.getBytes(png.id)) ?? [])]).toEqual(PNG);
    const stored = parseSketch(new TextDecoder().decode((await account.store.getBytes(json.id))!));
    expect(stored?.strokes).toHaveLength(1);
    await vi.waitFor(() =>
      expect(editNote).toHaveBeenLastCalledWith(
        id,
        `Garden\n\n![Sketch](saver-asset:${png.id} "saver-sketch:${json.id}")`,
      ),
    );
  });

  it('editing writes new assets and rewrites only its line', async () => {
    const OLD_PNG = uuid7();
    const OLD_JSON = uuid7();
    const body = `Garden  \n\n![Sketch](saver-asset:${OLD_PNG} "saver-sketch:${OLD_JSON}")\n\n* water  on Sundays`;
    const old: SketchData = {
      v: 1,
      width: 640,
      height: 320,
      strokes: [
        {
          tool: 'pen',
          ink: 'accent',
          points: [
            [5, 5, 0.5],
            [30, 30, 0.5],
          ],
        },
      ],
    };
    const { account } = await offlineAccount(uuid7());
    const id = uuid7();
    await account.store.transaction(async () => {
      await account.store.putBytes(OLD_PNG, new Uint8Array(PNG));
      await account.store.putBytes(OLD_JSON, new TextEncoder().encode(sketchJson(old)));
    });
    const row = (aid: string, role: string, mime: string) =>
      ({
        id: aid,
        item_id: id,
        role,
        mime,
        state: 'pending_upload',
        sha256: aid,
      }) as unknown as Row;
    const editNote = vi.fn<(id: string, body: string) => Promise<string>>(async () => 'rev');
    mountNotebook(noteItem(id, body), {
      app: {
        account: Object.assign(account, { editNote }),
        library: {
          assets: new Map([
            [
              id,
              [
                row(OLD_PNG, 'sketch', 'image/png'),
                row(OLD_JSON, 'sketch_data', 'application/json'),
              ],
            ],
          ]),
          devices: new Map(),
        },
      },
    });
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Edit sketch' })),
    );
    await vi.waitFor(() => expect(strokes()).toBe(1));
    draw(surface(), [100, 100], [200, 150]);
    expect(strokes()).toBe(2);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Done' })));
    await vi.waitFor(async () => expect(await itemAssets(account, id)).toHaveLength(2));
    const rows = await itemAssets(account, id);
    const png = rows.find((r) => r.role === 'sketch')!;
    const json = rows.find((r) => r.role === 'sketch_data')!;
    expect([png.id, json.id]).not.toContain(OLD_PNG);
    await vi.waitFor(() =>
      expect(editNote).toHaveBeenLastCalledWith(
        id,
        body.replace(`${OLD_PNG} "saver-sketch:${OLD_JSON}`, `${png.id} "saver-sketch:${json.id}`),
      ),
    );
    expect(editNote).toHaveBeenCalledTimes(1);
  });

  it('Cancel on a new sketch leaves no line and no assets', async () => {
    const { editor, account, id, editNote } = await setup('Garden');
    const ed = editor();
    act(() => void ed.commands.setTextSelection(ed.state.doc.content.size - 1));
    type(ed, ' /sketch');
    await act(async () => void fireEvent.keyDown(ed.view.dom, { key: 'Enter' }));
    draw(surface(), [10, 10], [80, 60]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.querySelector('.nb-pad-surface')).toBeNull();
    await new Promise((r) => setTimeout(r, 600));
    expect(await itemAssets(account, id)).toHaveLength(0);
    for (const call of editNote.mock.calls) expect(call[1]).not.toContain('saver-asset');
  });
});

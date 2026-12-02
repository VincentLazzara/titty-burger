// @vitest-environment jsdom
// vitest:effects_editor (WP-10.64, ADR-0021 §3): the effects editor sheet with a mocked effects
// worker client and account. Picking an effect, a preset, a control (the spec turns Custom), an ink
// and the compare toggle re-render the preview; the grid's tiles render after it; Save bakes at most
// 2048 px, writes the `effect` asset row (role, bucket, acquisition edit, source, no label, the
// spec as edit_params), and writes items.shown_asset_id only after the server marked it uploaded;
// Undo restores the previous shown id; Remake opens on the version's own settings and source; the
// phone layout below 720 px; Esc asks first only with unsaved changes; errors say what happened.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { presetSpec } from '@/core/effects/registry';
import type { EffectSpec } from '@/core/effects/types';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { bakeEffect, renderEffectPreview } from '@/workers/effects_client';
import { EffectsEditorHost, PREVIEW_SIDE, THUMB_SIDE } from './EffectsEditor';
import { effectsEditor } from './effects_editor';
import { addEffectVersion, waitUploaded } from '@/data/versions';

vi.mock('@/workers/effects_client', () => ({
  renderEffectPreview: vi.fn(),
  bakeEffect: vi.fn(),
  disposeEffectsWorker: vi.fn(),
}));

const preview = vi.mocked(renderEffectPreview);
const bake = vi.mocked(bakeEffect);

let phone = false;
beforeEach(() => {
  phone = false;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width'),
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  // jsdom draws nothing: the sheet must work without a 2D context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  preview.mockReset();
  preview.mockImplementation(async (_blob, _spec, side) => ({
    width: side,
    height: Math.round(side * 0.75),
    data: new Uint8ClampedArray(4),
  }));
  bake.mockReset();
  bake.mockResolvedValue({
    blob: new Blob([new Uint8Array([7, 7, 7])], { type: 'image/webp' }),
    mime: 'image/webp',
    width: 2048,
    height: 1536,
    sha256: 'e'.repeat(64),
  });
});
afterEach(() => {
  act(() => effectsEditor.close());
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function asset(id: string, role: string, fields: Partial<Row> = {}): Row {
  return {
    id,
    item_id: 'item-1',
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/jpeg',
    sha256: id.padEnd(64, '0'),
    bucket: role === 'original' ? 'originals' : 'derived',
    storage_path: `u/${id}`,
    width: 2400,
    height: 1800,
    created_at: '2026-11-10T00:00:00Z',
    ...fields,
  } as Row;
}

const COVER = asset('cover', 'original');
const POLISHED = asset('polished', 'polished', { mime: 'image/webp' });
const CUSTOM: EffectSpec = {
  effect: 'halftone',
  preset: null,
  params: {
    shape: 'line',
    cell: 14,
    angle: 20,
    contrast: 1.3,
    inks: ['#00838a'],
    paper: '#d6bf98',
  },
  v: 1,
};
const MADE = asset('made', 'effect', {
  mime: 'image/png',
  source_asset_id: 'polished',
  edit_params: CUSTOM,
  created_at: '2026-11-14T00:00:00Z',
});

const item = (fields: Partial<Row> = {}) =>
  ({
    id: 'item-1',
    type: 'product',
    title: 'Puma Suede',
    cover_asset_id: 'cover',
    shown_asset_id: null,
    deleted_at: null,
    ...fields,
  }) as Row;

/** The sheet over a mocked account whose sync loop marks pending assets uploaded on `uploadOn`. */
function setup(opts: { assets?: Row[]; item?: Row; uploadOn?: number; uploadAs?: string } = {}) {
  const it = opts.item ?? item();
  const assets = opts.assets ?? [COVER];
  const rows = new Map<string, Row>();
  const log: string[] = [];
  let syncs = 0;
  const write = vi.fn(async (entity: string, id: string, fields: Row) => {
    log.push(`${entity} ${JSON.stringify(fields.shown_asset_id ?? fields.role ?? null)}`);
    if (entity === 'assets') rows.set(id, { ...rows.get(id), ...fields, id });
  });
  const sync = vi.fn(async () => {
    syncs++;
    if (syncs >= (opts.uploadOn ?? 1)) {
      for (const [id, r] of rows) {
        if (r.state === 'pending_upload')
          rows.set(id, { ...r, state: opts.uploadAs ?? 'uploaded' });
      }
      log.push('uploaded');
    }
  });
  const store = {
    getBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
    transaction: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    putBytes: vi.fn(async () => undefined),
    queueUpload: vi.fn(async () => undefined),
    row: vi.fn(async (_e: string, id: string) => rows.get(id) ?? null),
  };
  const notify = vi.fn();
  const app = {
    account: { write, delete: vi.fn(), store, userId: 'user-1', deviceId: 'device-1' },
    sync: { sync },
    cache: {
      url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)),
      blob: vi.fn(() => Promise.resolve(new Blob([new Uint8Array([1])]))),
    },
    library: {
      assets: new Map([[it.id, assets]]),
      products: new Map(),
      auctions: new Map(),
      index: { byId: new Map([[it.id, it]]), reading: new Map(), transcripts: new Map() },
    },
    notify,
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <EffectsEditorHost />
      </TipProvider>
    </AppContext.Provider>,
  );
  return { it, write, sync, store, rows, log, notify };
}

const sheet = () => document.querySelector<HTMLElement>('[data-effects-editor]')!;
const tile = (id: string) =>
  sheet().querySelector<HTMLButtonElement>(`[data-effect-tile="${id}"]`)!;
const lastSpec = () => preview.mock.calls.filter((c) => c[2] === PREVIEW_SIDE).at(-1)?.[1];
const versionName = () => sheet().querySelector('[data-version-name]')?.textContent;

async function open(it: Row, from?: Row) {
  await act(async () => effectsEditor.open(it, from));
  await waitFor(() => expect(lastSpec()).toBeDefined());
}

describe('the effects editor', () => {
  it('opens on Riso, renders the preview at 1000 px, then every tile at 240 px', async () => {
    const { it: i } = setup();
    await open(i);
    expect(sheet().getAttribute('data-effects-editor')).toBe('desktop');
    expect(lastSpec()).toEqual(presetSpec('riso'));
    expect(tile('riso').getAttribute('aria-pressed')).toBe('true');
    expect(versionName()).toBe('New version: Riso · Pink & blue');
    expect(screen.getByText('Saved beside the original, which never changes.')).toBeTruthy();
    await waitFor(() =>
      expect(preview.mock.calls.filter((c) => c[2] === THUMB_SIDE)).toHaveLength(9),
    );
    // Each tile is the item's own picture in that effect's first preset.
    const thumbs = preview.mock.calls.filter((c) => c[2] === THUMB_SIDE).map((c) => c[1]);
    expect(thumbs.find((s) => s.effect === 'dither')).toEqual(presetSpec('dither'));
    await waitFor(() => expect(sheet().querySelectorAll('[data-thumb="ready"]')).toHaveLength(9));
    // No source switch without a cut-out; the ink slots are there for Riso.
    expect(within(sheet()).queryByRole('radiogroup', { name: 'From' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose ink 2' })).toBeTruthy();
  });

  it('picks an effect and a preset; a changed control makes it Custom', async () => {
    const { it: i } = setup();
    await open(i);
    await act(async () => fireEvent.click(tile('halftone')));
    await waitFor(() => expect(lastSpec()).toEqual(presetSpec('halftone')));
    expect(versionName()).toBe('New version: Halftone · Newsprint');
    // Choice controls are segmented, named by the catalog.
    const shape = screen.getByRole('radiogroup', { name: 'Shape' });
    expect(
      within(shape)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['Dots', 'Lines', 'Squares']);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Big dots/ })));
    await waitFor(() => expect(lastSpec()?.preset).toBe('big_dots'));
    expect(sheet().querySelector('[data-custom]')).toBeNull();
    // The cell reads in px at the 1000 px reference; one step right is Custom.
    const dot = screen.getByRole('slider', { name: 'Dot size' });
    expect(dot.getAttribute('aria-valuetext')).toBe('18 px');
    await act(async () => fireEvent.keyDown(dot, { key: 'ArrowRight' }));
    await waitFor(() => expect(lastSpec()?.params.cell).toBe(19));
    expect(lastSpec()?.preset).toBeNull();
    expect(sheet().querySelector('[data-custom]')?.textContent).toBe('Custom');
    expect(versionName()).toBe('New version: Halftone · Custom');
    expect(screen.getByRole('slider', { name: 'Angle' }).getAttribute('aria-valuetext')).toBe(
      '30°',
    );
    // Each effect keeps its settings while another is looked at.
    await act(async () => fireEvent.click(tile('crt')));
    await waitFor(() => expect(lastSpec()?.effect).toBe('crt'));
    expect(sheet().querySelector('[data-inks]')).toBeNull(); // no ink slots for CRT
    await act(async () => fireEvent.click(tile('halftone')));
    await waitFor(() => expect(lastSpec()?.params.cell).toBe(19));
  });

  it('changes an ink and the paper from the library', async () => {
    const { it: i } = setup();
    await open(i);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Yellow' })));
    await waitFor(() => expect(lastSpec()?.params.inks).toEqual(['#ffe800', '#0078bf']));
    expect(lastSpec()?.preset).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Choose paper colour' })),
    );
    expect(screen.getByText('Pick a paper colour')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Kraft paper' })));
    await waitFor(() => expect(lastSpec()?.params.paper).toBe('#d6bf98'));
    expect(versionName()).toBe('New version: Riso · Custom');
  });

  it('Show original lays the original over the whole preview', async () => {
    const { it: i } = setup();
    await open(i);
    await waitFor(() => expect(sheet().querySelector('[data-effect-preview]')).not.toBeNull());
    expect(sheet().querySelector('[data-compare-original]')).toBeNull();
    const show = screen.getByRole('button', { name: 'Show original' });
    await act(async () => fireEvent.click(show));
    expect(show.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() =>
      expect(
        sheet().querySelector<HTMLImageElement>('[data-compare-original]')?.style.clipPath,
      ).toBe('inset(0 0% 0 0)'),
    );
    expect(screen.getByRole('slider', { name: 'Compare with original' })).toBeTruthy();
  });

  it('saves the asset row, and shows it on the card only once it is uploaded', async () => {
    const {
      it: i,
      write,
      rows,
      log,
    } = setup({ item: item({ shown_asset_id: 'cover' }), uploadOn: 2 });
    await open(i);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Save as new version' })),
    );
    await waitFor(() =>
      expect(sheet().querySelector('[data-editor-phase]')?.getAttribute('data-editor-phase')).toBe(
        'saved',
      ),
    );
    expect(bake).toHaveBeenCalledWith(
      expect.any(Blob),
      presetSpec('riso'),
      expect.objectContaining({ maxSide: 2048 }),
    );
    const [[entity, id, row]] = write.mock.calls.filter((c) => c[0] === 'assets');
    expect(entity).toBe('assets');
    expect(row).toMatchObject({
      item_id: 'item-1',
      role: 'effect',
      bucket: 'derived',
      acquisition: 'edit',
      source_asset_id: 'cover',
      label: null,
      edit_params: presetSpec('riso'),
      mime: 'image/webp',
      width: 2048,
      height: 1536,
      sha256: 'e'.repeat(64),
      state: 'pending_upload',
      storage_path: `user-1/${'e'.repeat(64)}`,
    });
    expect(rows.get(id)?.state).toBe('uploaded');
    // The row first, then the upload, and only then the shown version.
    expect(log).toEqual(['assets "effect"', 'uploaded', `items "${id}"`, 'uploaded']);
    expect(write).toHaveBeenCalledWith('items', 'item-1', { shown_asset_id: id });
    expect(screen.getByText('The card now shows this version.')).toBeTruthy();
    expect(sheet().textContent).toContain('Saved Riso · Pink & blue');
    // Undo puts the previous shown version back; the new version stays.
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith('items', 'item-1', { shown_asset_id: 'cover' }),
    );
    expect(write.mock.calls.filter((c) => c[0] === 'assets')).toHaveLength(1);
  });

  it('says when the upload failed and never shows a pending version on the card', async () => {
    const { it: i, write } = setup({ uploadAs: 'failed' });
    await open(i);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Save as new version' })),
    );
    await waitFor(() => expect(sheet().querySelector('[data-editor-error]')).not.toBeNull());
    expect(sheet().querySelector('[data-editor-error]')?.textContent).toBe(
      t('effects.editor.error.upload'),
    );
    expect(write).not.toHaveBeenCalledWith('items', expect.anything(), expect.anything());
  });

  it('says when the effect could not be made, and writes nothing', async () => {
    bake.mockRejectedValue(new Error('too large'));
    const { it: i, write } = setup();
    await open(i);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Save as new version' })),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(t('effects.editor.error.bake')),
    );
    expect(write).not.toHaveBeenCalled();
  });

  it('Remake opens on the version’s settings, from its source (the cut-out)', async () => {
    const { it: i } = setup({ assets: [COVER, POLISHED, MADE] });
    await open(i, MADE);
    expect(lastSpec()).toEqual(CUSTOM);
    expect(tile('halftone').getAttribute('aria-pressed')).toBe('true');
    expect(sheet().querySelector('[data-custom]')).not.toBeNull();
    const from = screen.getByRole('radiogroup', { name: 'From' });
    expect(within(from).getByRole('radio', { name: 'Cut-out' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByRole('slider', { name: 'Dot size' }).getAttribute('aria-valuetext')).toBe(
      '14 px',
    );
  });

  it('matches a preset again whatever order the stored keys come back in (jsonb)', async () => {
    // Postgres jsonb reorders object keys: Big dots as the server hands it back, one step off.
    const stored = asset('reordered', 'effect', {
      mime: 'image/png',
      source_asset_id: 'cover',
      edit_params: {
        v: 1,
        params: {
          cell: 19,
          inks: ['#3255a4'],
          angle: 30,
          paper: '#f4efe4',
          shape: 'dot',
          contrast: 1.2,
        },
        effect: 'halftone',
        preset: null,
      },
      created_at: '2026-11-15T00:00:00Z',
    });
    const { it: i } = setup({ assets: [COVER, stored] });
    await open(i, stored);
    expect(sheet().querySelector('[data-custom]')).not.toBeNull();
    const dot = screen.getByRole('slider', { name: 'Dot size' });
    await act(async () => fireEvent.keyDown(dot, { key: 'ArrowLeft' }));
    await waitFor(() => expect(lastSpec()?.preset).toBe('big_dots'));
    expect(sheet().querySelector('[data-custom]')).toBeNull();
  });

  it('closes on Esc, asking first only when the settings changed', async () => {
    const { it: i } = setup();
    await open(i);
    await act(async () =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }),
    );
    expect(sheet()).toBeNull();
    await open(i);
    await act(async () => fireEvent.click(tile('bitmap')));
    await act(async () =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }),
    );
    const ask = await screen.findByRole('dialog', { name: 'Discard these settings?' });
    expect(sheet()).not.toBeNull();
    await act(async () => fireEvent.click(within(ask).getByRole('button', { name: 'Discard' })));
    await waitFor(() => expect(sheet()).toBeNull());
  });

  it('uses the phone layout below 720 px: two controls, then more settings and inks', async () => {
    phone = true;
    const { it: i } = setup();
    await open(i);
    expect(sheet().getAttribute('data-effects-editor')).toBe('phone');
    expect(sheet().querySelectorAll('[data-control]')).toHaveLength(2);
    expect(sheet().querySelector('[data-inks]')).toBeNull();
    expect(screen.queryByRole('slider', { name: 'Compare with original' })).toBeNull();
    expect(sheet().textContent).toContain('Riso · Pink & blue · saved beside the original');
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'More settings and inks' })),
    );
    expect(sheet().querySelectorAll('[data-control]')).toHaveLength(4);
    expect(sheet().querySelector('[data-inks]')).not.toBeNull();
  });
});

describe('the version writes for an effect', () => {
  it('waits for the upload, running the sync loop, and gives up after its time', async () => {
    let state = 'pending_upload';
    let t = 0;
    const account = { store: { row: vi.fn(async () => ({ id: 'a', state, deleted_at: null })) } };
    const sync = { sync: vi.fn(async () => void (t += 1000)) };
    const now = () => t;
    await expect(waitUploaded(account as never, sync, 'a', { timeoutMs: 2500, now })).resolves.toBe(
      'timeout',
    );
    state = 'uploaded';
    await expect(waitUploaded(account as never, sync, 'a', { now })).resolves.toBe('uploaded');
    account.store.row.mockResolvedValueOnce(null as never);
    await expect(waitUploaded(account as never, sync, 'a', { now })).resolves.toBe('failed');
  });

  it('writes one transaction: bytes, upload entry, then the row', async () => {
    const order: string[] = [];
    const account = {
      userId: 'u',
      deviceId: 'd',
      write: vi.fn(async (e: string) => void order.push(`write ${e}`)),
      store: {
        transaction: vi.fn(async (fn: () => Promise<unknown>) => {
          order.push('begin');
          await fn();
          order.push('commit');
        }),
        putBytes: vi.fn(async () => void order.push('bytes')),
        queueUpload: vi.fn(async () => void order.push('queue')),
      },
    };
    const id = await addEffectVersion(
      account as never,
      'item-1',
      'cover',
      {
        blob: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
        mime: 'image/png',
        width: 10,
        height: 8,
        sha256: 'f'.repeat(64),
      },
      presetSpec('bitmap'),
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(order).toEqual(['begin', 'bytes', 'queue', 'write assets', 'commit']);
  });
});

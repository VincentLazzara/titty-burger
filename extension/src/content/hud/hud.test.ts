// vitest:hud (WP-2.14, WP-10.11): the save HUD in a JSDOM page. Listing values the page did not
// give show "Unknown" and accept a correction; the collection picker, tags and note send their
// requests; the image failure card keeps its WP-1.1 actions. The note box works on pages that trap
// focus and keys (an image viewer): page listeners never see its keys (also ones added after its
// first card), page focus traps cannot keep focus away, the card mounts inside an open modal
// dialog, and an empty note says so.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { HudState } from '../../acquire/capture';
import { HOST_ID, Hud, modalDialog } from './hud';
import type { SavedInfo } from './types';

const ITEM = '0199d000-0000-7000-8000-000000000001';

function setup(
  replies: Record<string, unknown> = {},
  html = '<!doctype html><html><body><p>page</p></body></html>',
) {
  const dom = new JSDOM(html, {
    url: 'https://auctions.example/lot/1',
  });
  const sent: Record<string, unknown>[] = [];
  const hud = new Hud(dom.window.document, {
    t: (key, ...subs) => (subs.length ? `${key}:${subs.join('|')}` : key),
    send: async <T>(message: Record<string, unknown>) => {
      sent.push(message);
      const value = replies[message.cmd as string];
      return (
        value instanceof Error ? { ok: false, error: value.message } : { ok: true, value }
      ) as T;
    },
    trusted: () => true,
  });
  const card = () =>
    dom.window.document
      .getElementById(HOST_ID)!
      .shadowRoot!.querySelector<HTMLElement>(`[data-item="${ITEM}"]`)!;
  const click = (selector: string) => card().querySelector<HTMLElement>(selector)!.click();
  return { dom, hud, sent, card, click };
}

const auction: SavedInfo = {
  type: 'auction',
  collection: null,
  tags: [],
  note: null,
  canNote: true,
  listing: {
    problem: null,
    fields: [
      { key: 'current_bid', type: 'money', value: 35, currency: null, edited: false },
      { key: 'ends_at', type: 'time', value: null, tzAssumed: false, edited: false },
      { key: 'lot_number', type: 'text', value: '5512', edited: false },
    ],
  },
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('HUD', () => {
  it('shows Unknown for a missing value and stores a correction', async () => {
    const corrected: SavedInfo = {
      ...auction,
      listing: {
        problem: null,
        fields: auction.listing!.fields.map((f) =>
          f.key === 'ends_at' ? { ...f, value: '2026-10-21T00:00:00.000Z', edited: true } : f,
        ),
      },
    };
    const { hud, sent, card, click } = setup({ hudCorrect: corrected });
    hud.show({ itemId: ITEM, phase: 'saved', titleKey: 'hudSavedItem', saved: auction });
    expect(card().querySelector('.title')!.textContent).toBe('hudSavedItem');
    expect(card().querySelector('.detail')!.textContent).toBe('hudInInbox');
    const ends = card().querySelector<HTMLElement>('[data-field="ends_at"]')!;
    expect(ends.dataset.unknown).toBe('true');
    expect(ends.querySelector('.value')!.textContent).toBe('hudUnknown');
    expect(card().querySelector('[data-field="current_bid"] .value')!.textContent).toBe(
      '35 hudCurrencyUnknown',
    );

    click('button[data-action="edit-field"][data-field="ends_at"]');
    const input = card().querySelector<HTMLInputElement>('[data-role="field-input"]')!;
    expect(input.type).toBe('datetime-local');
    input.value = '2026-10-20T19:00';
    click('button[data-action="save-field"]');
    await flush();
    expect(sent).toEqual([
      {
        cmd: 'hudCorrect',
        itemId: ITEM,
        key: 'ends_at',
        value: new Date('2026-10-20T19:00').toISOString(),
      },
    ]);
    const after = card().querySelector<HTMLElement>('[data-field="ends_at"]')!;
    expect(after.dataset.unknown).toBe('false');
    expect(after.dataset.edited).toBe('true');
    expect(after.querySelector('.edited')!.textContent).toBe('hudEdited');
  });

  it('refuses an empty correction without a request', async () => {
    const { hud, sent, card, click } = setup();
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    click('button[data-action="edit-field"][data-field="current_bid"]');
    card().querySelector<HTMLInputElement>('[data-role="field-input"]')!.value = '';
    click('button[data-action="save-field"]');
    await flush();
    expect(sent).toEqual([]);
    expect(card().querySelector('.editor .small')!.textContent).toBe('hudCorrectFailed');
  });

  it('opens the picker for Choose…, filters it and moves the item', async () => {
    const studio = { id: '0199d000-0000-7000-8000-0000000000aa', name: 'Studio' };
    const apartment = { id: '0199d000-0000-7000-8000-0000000000bb', name: 'Apartment' };
    const { hud, sent, card, click } = setup({
      hudCollections: { remembered: apartment, recent: [studio], all: [apartment, studio] },
      hudMove: { ...auction, listing: null, type: 'image', collection: studio },
    });
    const image: SavedInfo = { ...auction, type: 'image', listing: null, openPicker: true };
    hud.show({ itemId: ITEM, phase: 'saved', saved: image });
    await flush();
    const names = [...card().querySelectorAll('button[data-action="pick-collection"]')].map(
      (b) => b.textContent,
    );
    expect(names).toEqual(['hudInbox', 'Apartment', 'Studio']);
    const filter = card().querySelector<HTMLInputElement>('[data-role="collection-filter"]')!;
    filter.value = 'stu';
    filter.dispatchEvent(new filter.ownerDocument.defaultView!.Event('input'));
    const shown = [
      ...card().querySelectorAll<HTMLButtonElement>('button[data-action="pick-collection"]'),
    ].filter((b) => !b.hidden);
    expect(shown.map((b) => b.textContent)).toEqual(['Studio']);
    click(`button[data-collection="${studio.id}"]`);
    await flush();
    expect(sent.at(-1)).toEqual({
      cmd: 'hudMove',
      itemId: ITEM,
      collectionId: studio.id,
      remember: false,
    });
    expect(card().querySelector('.detail')!.textContent).toBe('hudInCollection:Studio');
    expect(card().querySelector('[data-role="collection-filter"]')).toBeNull();
  });

  it('adds a tag and saves a note', async () => {
    const tagged = { ...auction, tags: [{ tag: 'kitchen', rule: false }] };
    const { hud, sent, card, click } = setup({
      hudTag: tagged,
      hudNote: { ...tagged, note: 'Bid at most 60' },
    });
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    click('button[data-action="tags"]');
    card().querySelector<HTMLInputElement>('[data-role="tag-input"]')!.value = 'kitchen';
    click('button[data-action="add-tag"]');
    await flush();
    expect(sent.at(-1)).toEqual({ cmd: 'hudTag', itemId: ITEM, tag: 'kitchen', remove: false });
    expect(card().querySelector('.tag')!.textContent).toContain('kitchen');

    click('button[data-action="add-note"]');
    card().querySelector('textarea')!.value = 'Bid at most 60';
    click('button[data-action="save-note"]');
    await flush();
    expect(sent.at(-1)).toEqual({ cmd: 'hudNote', itemId: ITEM, body: 'Bid at most 60' });
    expect(card().querySelector('.panel')!.textContent).toBe('hudNoteSaved');
  });

  it('keeps the image failure card of WP-1.1', () => {
    const { hud, card } = setup();
    const failed: HudState = { itemId: ITEM, phase: 'failed', canScreenshot: true };
    hud.show(failed);
    const actions = [...card().querySelectorAll<HTMLElement>('button[data-action]')].map(
      (b) => b.dataset.action,
    );
    expect(actions).toEqual(['close', 'retry', 'screenshot']);
    expect(card().querySelector('.title')!.textContent).toBe('hudFailed');
  });

  it('says why no listing values were read', () => {
    const { hud, card } = setup();
    hud.show({
      itemId: ITEM,
      phase: 'saved',
      saved: { ...auction, listing: { problem: 'challenge', fields: [] } },
    });
    expect(card().querySelector('.detail')!.textContent).toBe('hudInInbox hudListingChallenge');
  });

  it('says so when the note is empty, and sends nothing', async () => {
    const { hud, sent, card, click } = setup({ hudNote: auction });
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    click('button[data-action="add-note"]');
    card().querySelector('textarea')!.value = '   ';
    click('button[data-action="save-note"]');
    await flush();
    expect(sent).toEqual([]);
    expect(card().querySelector('.panel .small')!.textContent).toBe('hudNoteEmpty');
    // The box stays open and holds focus for the note.
    const root = card().getRootNode() as ShadowRoot;
    expect(root.activeElement).toBe(card().querySelector('textarea'));
  });
});

describe('HUD on a page that traps focus and keys', () => {
  const VIEWER =
    '<!doctype html><html><body><div id="viewer" role="dialog" aria-modal="true">' +
    '<button id="close">Close</button><img alt="product"></div></body></html>';

  function viewer() {
    const ctx = setup(
      {
        hudNote: { ...auction, note: 'Bid at most 60' },
        hudTag: { ...auction, tags: [{ tag: 'garage', rule: false }] },
      },
      VIEWER,
    );
    const { dom, hud, card, click } = ctx;
    const doc = dom.window.document;
    const win = dom.window;
    const close = doc.getElementById('close')!;
    // The viewer's handlers, as an image viewer has them: keys go to the gallery, and focus that
    // leaves the viewer is put back on its close button.
    const keys: string[] = [];
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      doc.addEventListener(type, (e) => keys.push(`${type}:${(e as KeyboardEvent).key}`), true);
      win.addEventListener(type, (e) => keys.push(`win-${type}:${(e as KeyboardEvent).key}`));
    }
    doc.addEventListener(
      'focusin',
      (e) => {
        if (!doc.getElementById('viewer')!.contains(e.target as Node)) close.focus();
      },
      true,
    );
    close.focus();
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    click('button[data-action="add-note"]');
    const field = () => card().querySelector('textarea')!;
    const active = () => (card().getRootNode() as ShadowRoot).activeElement;
    const type = (key: string) => {
      for (const t of ['keydown', 'keypress', 'keyup']) {
        field().dispatchEvent(
          new win.KeyboardEvent(t, { key, bubbles: true, composed: true, cancelable: true }),
        );
      }
    };
    return { ...ctx, doc, win, close, keys, field, active, type };
  }

  it('keeps keys typed in the note box from page listeners', () => {
    const { keys, type, field } = viewer();
    type('a');
    type('ArrowRight');
    type('Escape');
    expect(keys).toEqual([]);
    expect(field().isConnected).toBe(true);
  });

  it('still runs its own keys: Enter adds a tag', async () => {
    const { card, click, sent, keys, win } = viewer();
    click('button[data-action="tags"]');
    const input = card().querySelector<HTMLInputElement>('[data-role="tag-input"]')!;
    input.value = 'garage';
    input.dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }),
    );
    await flush();
    expect(sent.at(-1)).toEqual({ cmd: 'hudTag', itemId: ITEM, tag: 'garage', remove: false });
    expect(keys).toEqual([]);
  });

  it('keeps focus in the note box against a page focus trap, and saves the note', async () => {
    const { active, field, close, sent, click, card } = viewer();
    expect(active()).toBe(field());
    close.focus();
    // Page script took focus right after the user focused the box: it goes back.
    await flush();
    expect(active()).toBe(field());
    field().value = 'Bid at most 60';
    click('button[data-action="save-note"]');
    await flush();
    expect(sent.at(-1)).toEqual({ cmd: 'hudNote', itemId: ITEM, body: 'Bid at most 60' });
    expect(card().querySelector('.panel')!.textContent).toBe('hudNoteSaved');
  });

  it('lets the user move focus back to the page', async () => {
    const { active, field, close, doc, win } = viewer();
    expect(active()).toBe(field());
    close.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true, composed: true }));
    close.focus();
    await flush();
    expect(doc.activeElement).toBe(close);
  });

  it('lets focus go to a frame the user clicks into', async () => {
    const { active, field, doc } = viewer();
    // A frame in the viewer (a video, say), so the viewer's own trap lets it have focus.
    const frame = doc.createElement('iframe');
    doc.getElementById('viewer')!.append(frame);
    expect(active()).toBe(field());
    // A press in a cross-origin frame never reaches this window: focus just moves to the frame.
    frame.focus();
    await flush();
    expect(doc.activeElement).toBe(frame);
    expect(active()).not.toBe(field());
  });

  it('lets focus go when this window loses it (a frame or another app)', async () => {
    const { active, field, win } = viewer();
    expect(active()).toBe(field());
    field().blur();
    win.dispatchEvent(new win.FocusEvent('blur'));
    await flush();
    expect(active()).not.toBe(field());
  });

  it('keeps clicks and input in the card from page capture listeners', async () => {
    const { doc, win, field, card, click, sent } = viewer();
    const seen: string[] = [];
    for (const type of ['click', 'dblclick', 'input', 'beforeinput', 'paste', 'copy', 'cut']) {
      doc.addEventListener(type, () => seen.push(`doc:${type}`), true);
      win.addEventListener(type, () => seen.push(`win:${type}`), true);
    }
    card().dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, composed: true }));
    for (const type of ['beforeinput', 'input', 'paste', 'copy', 'cut']) {
      field().dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
    }
    // The card's own click handlers still run.
    field().value = 'Bid at most 60';
    click('button[data-action="save-note"]');
    await flush();
    expect(seen).toEqual([]);
    expect(sent.at(-1)).toEqual({ cmd: 'hudNote', itemId: ITEM, body: 'Bid at most 60' });
  });

  it('still runs its own input handlers: an empty-note message clears on typing', async () => {
    const { card, click, field, win } = viewer();
    click('button[data-action="save-note"]');
    await flush();
    const status = () => card().querySelector<HTMLElement>('.panel .small')!;
    expect(status().textContent).toBe('hudNoteEmpty');
    field().value = 'B';
    field().dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
    expect(status().textContent).toBe('');
  });

  it('stops pointer and input events at the card', () => {
    const { doc, win, field, card } = viewer();
    const seen: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'click', 'input', 'paste', 'wheel']) {
      doc.addEventListener(type, () => seen.push(type));
    }
    for (const type of ['pointerdown', 'mousedown', 'click', 'wheel']) {
      card().dispatchEvent(new win.MouseEvent(type, { bubbles: true, composed: true }));
    }
    field().dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
    field().dispatchEvent(new win.Event('paste', { bubbles: true, composed: true }));
    expect(seen).toEqual([]);
  });

  it('stays ahead of page capture listeners added after its first card', async () => {
    const { doc, win, hud, click, card, field, active } = viewer();
    // The first card closes; then the page opens a viewer that traps keys and focus on window
    // in the capture phase, and the user saves again.
    click('button[data-action="close"]');
    expect(doc.getElementById(HOST_ID)).toBeNull();
    const close = doc.getElementById('close')!;
    const seen: string[] = [];
    for (const type of ['keydown', 'keypress', 'keyup', 'focusin', 'focusout', 'input']) {
      win.addEventListener(
        type,
        (e) => {
          seen.push(type);
          if (type === 'focusin' && !doc.getElementById('viewer')!.contains(e.target as Node)) {
            close.focus();
          }
        },
        true,
      );
    }
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    click('button[data-action="add-note"]');
    await flush();
    expect(active()).toBe(field());
    for (const t of ['keydown', 'keypress', 'keyup']) {
      field().dispatchEvent(
        new win.KeyboardEvent(t, { key: 'a', bubbles: true, composed: true, cancelable: true }),
      );
    }
    field().dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
    expect(seen).toEqual([]);
    expect(card().isConnected).toBe(true);
  });

  it('stops guarding the page when the last card closes', () => {
    const { doc, win, close, keys, click } = viewer();
    expect(doc.getElementById(HOST_ID)).not.toBeNull();
    click('button[data-action="close"]');
    expect(doc.getElementById(HOST_ID)).toBeNull();
    close.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    expect(keys).toEqual(['keydown:x', 'win-keydown:x']);
  });
});

describe('HUD with a modal dialog open', () => {
  const PAGE =
    '<!doctype html><html><body><p>page</p><dialog id="lightbox"><img alt="big"></dialog></body></html>';

  it('finds the open modal dialog', () => {
    const { dom } = setup({}, PAGE);
    const doc = dom.window.document;
    expect(modalDialog(doc)).toBeNull();
    doc.getElementById('lightbox')!.setAttribute('open', '');
    expect(modalDialog(doc)).toBe(doc.getElementById('lightbox'));
  });

  it('mounts inside the open modal dialog and goes back when it closes', () => {
    const { dom, hud, card } = setup({}, PAGE);
    const doc = dom.window.document;
    const dialog = doc.getElementById('lightbox')!;
    dialog.setAttribute('open', '');
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    expect(doc.getElementById(HOST_ID)!.parentElement).toBe(dialog);
    expect(card().dataset.phase).toBe('saved');
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new dom.window.Event('close'));
    expect(doc.getElementById(HOST_ID)!.parentElement).toBe(doc.documentElement);
    expect(card().dataset.phase).toBe('saved');
  });

  it('moves into a modal dialog that opens while the card shows', async () => {
    const { dom, hud } = setup({}, PAGE);
    const doc = dom.window.document;
    hud.show({ itemId: ITEM, phase: 'saved', saved: auction });
    expect(doc.getElementById(HOST_ID)!.parentElement).toBe(doc.documentElement);
    doc.getElementById('lightbox')!.setAttribute('open', '');
    await flush();
    expect(doc.getElementById(HOST_ID)!.parentElement).toBe(doc.getElementById('lightbox'));
  });
});

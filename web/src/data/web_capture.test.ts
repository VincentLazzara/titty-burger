// vitest:web_capture (WP-10.28, R-51, ADR-0015 §4, TEST-42), the data side: a URL alone saves a
// bookmark at once, for the link-preview queue; images and files save with their original bytes
// (queued for the BlobStore's TUS upload); inside a collection the items join it; one transaction
// commits the batch and nothing reports a save before it; offline, the items wait in the outbox and
// the upload queue; capture never makes a product or an auction. The bar's draft is in
// ui/capture/capture_bar.test.tsx.
import { IDBKeyRange } from 'fake-indexeddb';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it, vi } from 'vitest';
import { Organizer } from '@/core/organize';
import { WebLocalDB } from '@/prefs/db';
import { offlineAccount } from '@/test/account';
import {
  Capture,
  captureLinks,
  captureUrl,
  fileInputs,
  linkInputs,
  MAX_CAPTURE_BYTES,
  uriListLinks,
} from './capture';
import { QuickNoteDraft, draftKey } from './drafts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  ),
  (c) => c.charCodeAt(0),
);
const PDF = new TextEncoder().encode('%PDF-1.4\n% a tiny test file\n');

const file = (bytes: Uint8Array, name: string, type: string) =>
  new File([bytes as Uint8Array<ArrayBuffer>], name, { type });

async function setup() {
  const { account, idb } = await offlineAccount(uuid7());
  const organize = new Organizer(account);
  return { account, idb, organize, capture: new Capture(account) };
}

describe('what counts as a link', () => {
  it('is one http(s) URL and nothing else', () => {
    expect(captureUrl('  https://example.com/a?b=1 \n')).toBe('https://example.com/a?b=1');
    expect(captureUrl('http://example.com')).toBe('http://example.com/');
    expect(captureUrl('see https://example.com')).toBeNull();
    expect(captureUrl('https://a.com https://b.com')).toBeNull();
    expect(captureUrl('ftp://example.com/x')).toBeNull();
    expect(captureUrl('javascript:alert(1)')).toBeNull();
    expect(captureUrl('example.com')).toBeNull();
    expect(captureUrl('')).toBeNull();
  });
});

describe('text that is only links (AU-6)', () => {
  const a = 'https://example.com/one';
  const b = 'https://example.org/two';
  it('gives one link per URL, one or several to a line', () => {
    expect(captureLinks(`${a}\n${b}\n`)).toEqual([
      { url: a, title: null },
      { url: b, title: null },
    ]);
    expect(captureLinks(`${a} ${b}`)).toEqual([
      { url: a, title: null },
      { url: b, title: null },
    ]);
    expect(captureLinks(`- ${a}\n• <${b}>\n\n`)).toEqual([
      { url: a, title: null },
      { url: b, title: null },
    ]);
    expect(captureLinks(` ${a} `)).toEqual([{ url: a, title: null }]);
  });

  it('takes one line of text before a URL as its title (a share sheet’s "title + link")', () => {
    expect(captureLinks(`Great lamp\n${a}`)).toEqual([{ url: a, title: 'Great lamp' }]);
    expect(captureLinks(`Great lamp\n${a}\nOld chair\n${b}`)).toEqual([
      { url: a, title: 'Great lamp' },
      { url: b, title: 'Old chair' },
    ]);
    expect(captureLinks(`Great lamp\n${a}\n${b}`)).toEqual([
      { url: a, title: 'Great lamp' },
      { url: b, title: null },
    ]);
  });

  it('is null for a note: two lines of text in a row, text last, words and a URL on a line', () => {
    expect(captureLinks(`Groceries\neggs\n${a}`)).toBeNull();
    expect(captureLinks(`${a}\nGreat lamp`)).toBeNull();
    expect(captureLinks(`see ${a}`)).toBeNull();
    expect(captureLinks('a thought')).toBeNull();
    expect(captureLinks('ftp://example.com/x')).toBeNull();
    expect(captureLinks(' \n ')).toBeNull();
  });

  it('drops the punctuation prose puts after a URL, unless it closes a "(" in it', () => {
    expect(captureUrl('https://example.com/a.')).toBe('https://example.com/a');
    expect(captureUrl('https://example.com/a?!')).toBe('https://example.com/a');
    expect(captureUrl('https://example.com/a),')).toBe('https://example.com/a');
    expect(captureUrl('https://en.wikipedia.org/wiki/Foo_(bar)')).toBe(
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    );
    expect(captureUrl('https://en.wikipedia.org/wiki/Foo_(bar)).')).toBe(
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    );
    expect(captureLinks(`Lamp:\n${a}.\n${b};`)).toEqual([
      { url: a, title: 'Lamp:' },
      { url: b, title: null },
    ]);
  });

  it('keeps each URL once in a batch, with the first title given', () => {
    expect(captureLinks(`${a}\n${b}\nGreat lamp\n${a}`)).toEqual([
      { url: a, title: 'Great lamp' },
      { url: b, title: null },
    ]);
    expect(uriListLinks(`${a}\r\n${a}\r\n`)).toEqual([{ url: a, title: null }]);
  });

  it('reads every link of a drop’s uri-list, skipping comments', () => {
    expect(uriListLinks(`# from Firefox\r\n${a}\r\n${b}\r\n`)).toEqual([
      { url: a, title: null },
      { url: b, title: null },
    ]);
  });

  it('saves one bookmark per link, the title line as its title', async () => {
    const { account, capture } = await setup();
    const result = await capture.save(linkInputs(captureLinks(`Great lamp\n${a}\n${b}`)!), null);
    expect(result.failed).toEqual([]);
    const items = await Promise.all(result.saved.map((id) => account.store.row('items', id)));
    expect(items.map((i) => [i?.type, i?.source_url, i?.title])).toEqual([
      ['bookmark', a, 'Great lamp'],
      ['bookmark', b, null],
    ]);
    account.close();
  });
});

describe('capture', () => {
  it('saves a URL alone as a bookmark at once, waiting for its preview', async () => {
    const { account, capture } = await setup();
    const result = await capture.save([{ kind: 'url', url: 'https://example.com/post' }], null);
    expect(result.failed).toEqual([]);
    const item = await account.store.row('items', result.saved[0]);
    expect(item).toMatchObject({
      type: 'bookmark',
      captured_by: 'web',
      source_url: 'https://example.com/post',
      source_domain: 'example.com',
    });
    expect(item?.preview_checked_at ?? null).toBeNull();
    expect((await account.store.rowsOfItem('item_collections', item!.id)).length).toBe(0);
    account.close();
  });

  it('never makes a product or an auction, even from a shop or auction link', async () => {
    const { account, capture } = await setup();
    const { saved } = await capture.save(
      [
        { kind: 'url', url: 'https://www.amazon.com/dp/B000000000' },
        { kind: 'url', url: 'https://hibid.com/lot/123/lamp' },
      ],
      null,
    );
    const types = await Promise.all(
      saved.map(async (id) => (await account.store.row('items', id))?.type),
    );
    expect(types).toEqual(['bookmark', 'bookmark']);
    expect(await account.store.rows('product_details')).toEqual([]);
    expect(await account.store.rows('auction_details')).toEqual([]);
    account.close();
  });

  it('saves images and files with their original bytes, queued for upload', async () => {
    const { account, capture } = await setup();
    const inputs = fileInputs([
      file(PNG_1X1, 'tile.png', 'image/png'),
      file(PNG_1X1, 'tile2.png', 'image/png'),
      file(PDF, 'Lease.pdf', 'application/pdf'),
    ]);
    const { saved, failed } = await capture.save(inputs, null);
    expect(failed).toEqual([]);
    const items = await Promise.all(saved.map((id) => account.store.row('items', id)));
    expect(items.map((i) => [i?.type, i?.captured_by])).toEqual([
      ['image', 'web'],
      ['image', 'web'],
      ['file', 'web'],
    ]);
    expect(items[2]?.title).toBe('Lease.pdf');
    for (const [n, bytes] of [
      [0, PNG_1X1],
      [2, PDF],
    ] as const) {
      const original = (await account.store.rowsOfItem('assets', saved[n])).find(
        (a) => a.role === 'original',
      )!;
      expect(original).toMatchObject({ state: 'pending_upload', bytes: bytes.length });
      expect(items[n]?.cover_asset_id).toBe(original.id);
      expect(Array.from((await account.store.getBytes(original.id as string))!)).toEqual(
        Array.from(bytes),
      );
    }
    expect((await account.store.uploads()).length).toBeGreaterThanOrEqual(3);
    account.close();
  });

  it('puts what is saved inside a collection in that collection', async () => {
    const { account, capture, organize } = await setup();
    const trip = await organize.createCollection('Lisbon trip');
    const { saved } = await capture.save(
      [
        { kind: 'url', url: 'https://example.com/' },
        ...fileInputs([file(PDF, 'a.pdf', 'application/pdf')]),
      ],
      trip,
    );
    for (const id of saved) {
      expect(
        (await account.store.rowsOfItem('item_collections', id)).map((r) => r.collection_id),
      ).toEqual([trip]);
    }
    account.close();
  });

  it('reports nothing saved when the local commit fails, and Retry saves it', async () => {
    const { account, capture } = await setup();
    const tx = vi
      .spyOn(account.store, 'transaction')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    const inputs = fileInputs([file(PNG_1X1, 'a.png', 'image/png')]);
    const first = await capture.save(inputs, null);
    expect(first.saved).toEqual([]);
    expect(first.failed.map((f) => [f.name, f.reason])).toEqual([['a.png', 'error']]);
    expect(await account.store.rows('items')).toEqual([]);
    tx.mockRestore();
    const again = await capture.save(
      first.failed.map((f) => f.input),
      null,
    );
    expect(again.saved.length).toBe(1);
    account.close();
  });

  it('refuses a file over the storage limit and saves the rest', async () => {
    const { account, capture } = await setup();
    const big = file(new Uint8Array(1), 'huge.mov', 'video/quicktime');
    Object.defineProperty(big, 'size', { value: MAX_CAPTURE_BYTES + 1 });
    const { saved, failed } = await capture.save(
      fileInputs([big, file(PDF, 'ok.pdf', 'application/pdf')]),
      null,
    );
    expect(saved.length).toBe(1);
    expect(failed.map((f) => [f.name, f.reason])).toEqual([['huge.mov', 'too_large']]);
    account.close();
  });

  it('keeps what is saved offline in the outbox and the upload queue', async () => {
    const { account, capture, env } = await setup().then(async (s) => ({
      ...s,
      env: s.account.env,
    }));
    expect(env.online()).toBe(false);
    await capture.save(fileInputs([file(PNG_1X1, 'offline.png', 'image/png')]), null);
    const ops = (await account.store.outbox()).map((o) => o.change.entity);
    expect(ops).toContain('items');
    expect(ops).toContain('assets');
    expect((await account.store.uploads()).length).toBeGreaterThan(0);
    account.close();
  });
});

describe('the bar’s note draft', () => {
  it('is kept per place, and saves where it was written', async () => {
    const { account, idb, organize } = await setup();
    const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
    const trip = await organize.createCollection('Lisbon trip');
    const home = new QuickNoteDraft(local, organize, draftKey(null));
    const inTrip = new QuickNoteDraft(local, organize, draftKey(trip));
    const a = { ...QuickNoteDraft.fresh(), text: 'home note' };
    const b = { ...QuickNoteDraft.fresh(), text: 'trip note' };
    await home.keep(a);
    await inTrip.keep(b);
    expect(await home.load()).toEqual(a);
    expect(await inTrip.load()).toEqual(b);
    // Saving a draft writes nothing to the account database before Save.
    expect(await account.store.rows('items')).toEqual([]);
    const bId = (await inTrip.save(b, trip))!;
    const aId = (await home.save(a, null))!;
    expect(
      (await account.store.rowsOfItem('item_collections', bId)).map((r) => r.collection_id),
    ).toEqual([trip]);
    expect(await account.store.row('items', aId)).toMatchObject({ body_md: 'home note' });
    expect(await account.store.rowsOfItem('item_collections', aId)).toEqual([]);
    expect(await home.load()).toBeNull();
    account.close();
    local.close();
  });
});

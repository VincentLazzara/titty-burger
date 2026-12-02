// vitest:report ("Report a problem", user 2026-11-29): a report is a note in the "Saver feedback"
// collection (made on first use, found again after) with the tag `bug`. Its body is the user's
// text, the pasted pictures as the note's own `note_image` assets, then a Context section the user
// did not type: the page, the route, the selection, the window, the theme, the build, the browser,
// the time and the recent console errors. One local transaction saves it all, offline too.
import { describe, expect, it } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import { Organizer } from '@/core/organize';
import type { ConsoleEntry } from '@/lib/console_ring';
import { offlineAccount } from '../test/account';
import {
  feedbackId,
  findFeedback,
  prepareReportImage,
  REPORT_TAG,
  reportMarkdown,
  saveReport,
  type ReportContext,
} from './report';

const NAME = 'Saver feedback';

const context = (over: Partial<ReportContext> = {}): ReportContext => ({
  route: '#/c/0193a-trip?item=0193b-tram',
  page: 'Lisbon trip',
  collection: { id: '0193a-trip', name: 'Lisbon trip' },
  item: { id: '0193b-tram', title: 'Tram 28', type: 'bookmark' },
  selected: ['0193c-one', '0193d-two'],
  search: null,
  viewport: { width: 1440, height: 900, dpr: 2 },
  theme: { shown: 'dark', setting: 'system', preset: 'lighttable' },
  online: false,
  build: { version: '0.1.0', bundle: 'index-Bx12.js', mode: 'production' },
  userAgent: 'Mozilla/5.0 (Macintosh) Firefox/146.0',
  time: '2026-11-29T14:02:03.120Z',
  timeZone: 'Europe/Lisbon',
  ...over,
});

const logs: ConsoleEntry[] = [
  { at: '2026-11-29T14:01:59.120Z', level: 'error', text: 'Sync failed TypeError: x is undefined' },
  { at: '2026-11-29T14:02:00.000Z', level: 'warn', text: 'a ``` fence inside' },
];

const png = () =>
  new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], { type: 'image/png' });

describe('report markdown', () => {
  it('puts the text first, then the pictures, then the context', () => {
    const md = reportMarkdown('  The tram card shows no picture.\n', ['a1', 'a2'], context(), logs);
    const [text, ...rest] = md.split('\n\n');
    expect(text).toBe('The tram card shows no picture.');
    expect(rest.slice(0, 2)).toEqual(['![Photo](saver-asset:a1)', '![Photo](saver-asset:a2)']);
    expect(md).toContain(
      '## Context\n\n- Page: Lisbon trip\n- Route: `#/c/0193a-trip?item=0193b-tram`',
    );
    for (const line of [
      '- Collection: Lisbon trip (`0193a-trip`)',
      '- Open item: Tram 28 (`0193b-tram`, bookmark)',
      '- Selected: `0193c-one`, `0193d-two`',
      '- Window: 1440 × 900 at 2x',
      '- Theme: dark (setting system, preset lighttable)',
      '- Online: no',
      '- Build: 0.1.0 · index-Bx12.js · production',
      '- Browser: Mozilla/5.0 (Macintosh) Firefox/146.0',
      '- Time: 2026-11-29T14:02:03.120Z (Europe/Lisbon)',
    ])
      expect(md).toContain(line);
    expect(md).not.toContain('- Search:');
  });

  it('fences the console in a fence longer than any it holds', () => {
    const md = reportMarkdown('x', [], context(), logs);
    expect(md).toContain('### Console (2)\n\n````text\n2026-11-29T14:01:59.120Z error Sync failed');
    expect(md.trimEnd().endsWith('````')).toBe(true);
  });

  it('gives the ids alone when the library has not read the names yet', () => {
    const md = reportMarkdown(
      'x',
      [],
      context({
        collection: { id: '0193a-trip', name: null },
        item: { id: '0193b-tram', title: null, type: null },
      }),
      [],
    );
    expect(md).toContain('- Collection: (`0193a-trip`)');
    expect(md).toContain('- Open item: (`0193b-tram`)');
  });

  it('says when nothing is selected and the console was quiet', () => {
    const md = reportMarkdown('x', [], context({ selected: [], collection: null, item: null }), []);
    expect(md).toContain('- Selected: none');
    expect(md).not.toContain('- Collection:');
    expect(md).not.toContain('- Open item:');
    expect(md).toContain('- Console: no errors or warnings since the page loaded');
  });
});

describe('secrets', () => {
  const jwt =
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

  it('never writes a sign-in return, a token, a key or an email that Saver adds', () => {
    const md = reportMarkdown(
      `Sign-in loops; my address is me@example.com and I pasted ${jwt}`,
      [],
      context({
        route: `#access_token=${jwt}&refresh_token=r1-refresh&expires_in=3600&type=magiclink`,
        page: 'Saver · me@example.com',
        search: 'from:me@example.com',
      }),
      [
        {
          at: '2026-11-29T14:01:59.120Z',
          level: 'error',
          text: 'GET 401 Authorization: Bearer abc.def key sb_secret_AbC123',
        },
      ],
    );
    for (const secret of [jwt, 'r1-refresh', 'abc.def', 'sb_secret_AbC123'])
      expect(md).not.toContain(secret);
    expect(md).toContain('- Route: `#access_token=[token]&refresh_token=[token]&expires_in=3600');
    expect(md).toContain('- Page: Saver · [email]');
    expect(md).toContain('- Search: from:[email]');
    expect(md).toContain('Bearer [token]');
    // The user's own words keep their email; a token in them still goes.
    expect(md).toMatch(/^Sign-in loops; my address is me@example\.com and I pasted \[token\]/);
  });
});

describe('saving a report', () => {
  it('makes "Saver feedback" on first use and files the note there with the tag bug', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const id = uuid7();
    const saved = await saveReport(account, organize, {
      id,
      text: 'Paste does nothing in the sheet',
      images: [],
      context: context(),
      logs,
      collectionName: NAME,
    });
    expect(saved.itemId).toBe(id);
    const collections = (await account.store.rows('collections')).filter((c) => c.name === NAME);
    expect(collections.map((c) => c.id)).toEqual([saved.collectionId]);
    const note = await account.store.row('items', id);
    expect(note).toMatchObject({ type: 'note', captured_by: 'web' });
    expect(String(note?.body_md)).toMatch(/^Paste does nothing in the sheet\n\n## Context\n/);
    const tags = (await account.store.rowsOfItem('item_tags', id)).map((r) => r.tag);
    expect(tags).toEqual([REPORT_TAG]);
    const member = await account.store.rowsOfItem('item_collections', id);
    expect(member.map((m) => m.collection_id)).toEqual([saved.collectionId]);
    // Offline, the rows wait in the outbox: the note syncs like any other.
    const entities = (await account.store.outbox()).map((o) => o.change.entity);
    expect(entities).toEqual(
      expect.arrayContaining([
        'collections',
        'items',
        'note_revisions',
        'item_collections',
        'item_tags',
      ]),
    );
    account.close();
  });

  it('files the next report in the same collection, whatever its letter case', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const gone = await organize.createCollection(NAME);
    await organize.deleteCollection(gone);
    const kept = await organize.createCollection('saver Feedback');
    expect(await findFeedback(account, NAME)).toBe(kept);
    const base = { images: [], context: context(), logs: [], collectionName: NAME };
    const a = await saveReport(account, organize, { ...base, id: uuid7(), text: 'one' });
    const b = await saveReport(account, organize, { ...base, id: uuid7(), text: 'two' });
    expect([a.collectionId, b.collectionId]).toEqual([kept, kept]);
    const live = (await account.store.rows('collections')).filter((c) => c.deleted_at == null);
    expect(live).toHaveLength(1);
    account.close();
  });

  it('gives "Saver feedback" the same id on every device, so first saves offline make one', async () => {
    const userId = uuid7();
    const base = { images: [], context: context(), logs: [], collectionName: NAME };
    const ids: (string | null)[] = [];
    for (const device of ['laptop', 'desk']) {
      const { account } = await offlineAccount(userId);
      const saved = await saveReport(account, new Organizer(account), {
        ...base,
        id: uuid7(),
        text: `from the ${device}`,
      });
      ids.push(saved.collectionId);
      account.close();
    }
    expect(ids).toEqual([feedbackId(userId), feedbackId(userId)]);
  });

  it('makes a new one when this device holds the shared one deleted', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const own = await organize.createCollection(NAME, null, feedbackId(account.userId));
    await organize.deleteCollection(own);
    const base = { images: [], context: context(), logs: [], collectionName: NAME };
    const saved = await saveReport(account, organize, { ...base, id: uuid7(), text: 'again' });
    expect(saved.collectionId).not.toBe(own);
    expect((await account.store.row('collections', saved.collectionId!))?.deleted_at).toBeNull();
    account.close();
  });

  it('writes nothing when the same report is saved again (a retry adds no second picture)', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const input = {
      id: uuid7(),
      text: 'once',
      images: [await prepareReportImage(png())],
      context: context(),
      logs: [],
      collectionName: NAME,
    };
    expect((await saveReport(account, organize, input)).created).toBe(true);
    const ops = (await account.store.outbox()).length;
    const again = await saveReport(account, organize, input);
    expect(again.created).toBe(false);
    expect(again.collectionId).toBe(feedbackId(account.userId));
    expect((await account.store.outbox()).length).toBe(ops);
    expect(await account.store.rowsOfItem('assets', input.id)).toHaveLength(1);
    account.close();
  });

  it('keeps pasted pictures as the note images, written after the note', async () => {
    const { account } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const id = uuid7();
    const image = await prepareReportImage(png());
    await saveReport(account, organize, {
      id,
      text: 'See the screenshot',
      images: [image, image],
      context: context(),
      logs: [],
      collectionName: NAME,
    });
    const assets = await account.store.rowsOfItem('assets', id);
    expect(assets).toHaveLength(2);
    for (const a of assets) {
      expect(a).toMatchObject({ role: 'note_image', mime: 'image/png', state: 'pending_upload' });
      expect(await account.store.getBytes(a.id)).toEqual(image.bytes);
    }
    const body = String((await account.store.row('items', id))?.body_md);
    for (const a of assets) expect(body).toContain(`![Photo](saver-asset:${a.id})`);
    const order = (await account.store.outbox()).map((o) => o.change.entity);
    expect(order.indexOf('items')).toBeLessThan(order.indexOf('assets'));
    account.close();
  });

  it('takes only pictures, up to 50 MB', async () => {
    await expect(
      prepareReportImage(new Blob(['hi'], { type: 'text/plain' })),
    ).rejects.toMatchObject({ reason: 'not_image' });
    const huge = { type: 'image/png', size: 51 * 2 ** 20 } as Blob;
    await expect(prepareReportImage(huge)).rejects.toMatchObject({ reason: 'too_large' });
  });
});

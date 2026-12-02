// vitest:cover_upload (WP-10.35, ADR-0018 §7): a cover uploaded from a file is a collection_media
// row, not an item. `cover` and `cover_media` exclude each other in one block_props write; a file
// that is not a raster image or is over 50 MiB is refused with its name; an upload is one undo
// step; replacing or removing the cover soft-deletes the old row and Undo brings it back.
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../../test/account';
import { MAX_COVER_BYTES, checkCoverFile } from './cover_upload';
import { PageEditor } from './editor';
import { pageBlockId } from './ids';
import { buildPage, type Page } from './model';
import { normalizePageStyle } from './style';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const P = pageBlockId(C);
const ITEM = '01920000-0000-7000-8000-0000000000a1';
const M1 = '01920000-0000-7000-8000-0000000000d1';
const M2 = '01920000-0000-7000-8000-0000000000d2';

const png = (text: string) => ({
  bytes: new TextEncoder().encode(text),
  mime: 'image/png',
  width: 1600,
  height: 900,
});

async function editor() {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    {
      entity: 'collections',
      row: { id: C, name: 'Apartment', deleted_at: null, field_versions: {} },
    },
  ]);
  const writes: { entity: string; fields: Record<string, unknown> }[] = [];
  const write = account.write.bind(account);
  account.write = (entity, id, fields) => {
    writes.push({ entity, fields: structuredClone(fields) });
    return write(entity, id, fields);
  };
  let page: Page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const refresh = async () => {
    page = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: await account.store.rows('collection_places'),
      members: [],
    });
  };
  const ed = new PageEditor(account, C, () => page, { seed: () => null });
  const run = async (fn: (e: PageEditor) => Promise<unknown>) => {
    await fn(ed);
    await refresh();
  };
  await run((e) => e.ensurePage());
  writes.length = 0;
  const style = async () =>
    normalizePageStyle((await account.store.row('page_blocks', P))?.block_props);
  const media = async () => account.store.rows('collection_media');
  return { account, ed, run, writes, style, media };
}

describe('checkCoverFile', () => {
  it('takes a raster image up to 50 MiB', () => {
    expect(checkCoverFile({ name: 'kitchen.jpg', type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(
      checkCoverFile({ name: 'a.avif', type: 'image/avif', size: MAX_COVER_BYTES }),
    ).toBeNull();
  });

  it('refuses other types and larger files, with the name', () => {
    expect(checkCoverFile({ name: 'plan.pdf', type: 'application/pdf', size: 10 })).toEqual({
      name: 'plan.pdf',
      reason: 'not_image',
    });
    expect(checkCoverFile({ name: 'logo.svg', type: 'image/svg+xml', size: 10 })).toEqual({
      name: 'logo.svg',
      reason: 'not_image',
    });
    expect(
      checkCoverFile({ name: 'huge.png', type: 'image/png', size: MAX_COVER_BYTES + 1 }),
    ).toEqual({ name: 'huge.png', reason: 'too_large' });
  });
});

describe('cover uploads', () => {
  it('writes a collection_media row and cover_media with cover null, in one write', async () => {
    const h = await editor();
    await h.run((e) => e.setStyle({ cover: ITEM }));
    h.writes.length = 0;
    await h.run((e) => e.uploadCover(M1, png('one')));
    const rows = await h.media();
    expect(rows).toMatchObject([
      { id: M1, collection_id: C, role: 'cover', state: 'pending_upload', mime: 'image/png' },
    ]);
    expect(await h.account.store.rows('items')).toEqual([]);
    const props = h.writes.filter((w) => w.entity === 'page_blocks');
    expect(props).toEqual([
      { entity: 'page_blocks', fields: { block_props: { cover: null, cover_media: M1 } } },
    ]);
    expect(await h.style()).toMatchObject({ cover: null, coverMedia: M1 });
  });

  it('choosing a library picture clears cover_media and soft-deletes the row', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, png('one')));
    h.writes.length = 0;
    await h.run((e) => e.setStyle({ cover: ITEM }));
    expect(h.writes.filter((w) => w.entity === 'page_blocks')).toEqual([
      { entity: 'page_blocks', fields: { block_props: { cover: ITEM, cover_media: null } } },
    ]);
    expect((await h.account.store.row('collection_media', M1))?.deleted_at).not.toBeNull();
    expect(await h.style()).toMatchObject({ cover: ITEM, coverMedia: null });
  });

  it('an upload is one undo step, and Undo brings the old cover back', async () => {
    const h = await editor();
    await h.run((e) => e.setStyle({ cover: ITEM }));
    await h.run((e) => e.uploadCover(M1, png('one')));
    await h.run((e) => e.undo());
    expect(await h.style()).toMatchObject({ cover: ITEM, coverMedia: null });
    expect((await h.account.store.row('collection_media', M1))?.deleted_at).not.toBeNull();
    await h.run((e) => e.redo());
    const style = await h.style();
    expect(style.cover).toBeNull();
    const live = (await h.media()).filter((r) => r.deleted_at == null);
    expect(live).toHaveLength(1);
    expect(style.coverMedia).toBe(live[0].id);
    expect(live[0].sha256).toBe((await h.account.store.row('collection_media', M1))?.sha256);
  });

  it('replacing an uploaded cover deletes the old row; Undo restores it as the cover', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, png('one')));
    await h.run((e) => e.uploadCover(M2, png('two')));
    expect((await h.account.store.row('collection_media', M1))?.deleted_at).not.toBeNull();
    expect(await h.style()).toMatchObject({ coverMedia: M2 });
    await h.run((e) => e.undo());
    const live = (await h.media()).filter((r) => r.deleted_at == null);
    expect(live).toHaveLength(1);
    const first = await h.account.store.row('collection_media', M1);
    expect(live[0]).toMatchObject({ sha256: first?.sha256, collection_id: C, role: 'cover' });
    expect((await h.style()).coverMedia).toBe(live[0].id);
    expect((await h.account.store.row('collection_media', M2))?.deleted_at).not.toBeNull();
  });

  it('a row written again is pending_upload and queued, even when the old one was uploaded', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, png('one')));
    const first = (await h.account.store.row('collection_media', M1))!;
    // The server marked it uploaded (media_mark_uploaded) and the browser pulled that.
    await h.account.store.saveRow('collection_media', { ...first, state: 'uploaded' });
    await h.run((e) => e.uploadCover(M2, png('two')));
    await h.run((e) => e.undo());
    const live = (await h.media()).filter((r) => r.deleted_at == null);
    expect(live).toHaveLength(1);
    // Only media_mark_uploaded writes uploaded: the upload verifies the object (the same bytes).
    expect(live[0]).toMatchObject({ state: 'pending_upload', sha256: first.sha256 });
    expect((await h.account.store.uploads()).map((u) => u.assetId)).toContain(live[0].id);
    const sent = h.writes.filter((w) => w.entity === 'collection_media');
    expect(sent.some((w) => w.fields.state === 'uploaded')).toBe(false);
  });

  it('removing the cover clears both keys and deletes the row', async () => {
    const h = await editor();
    await h.run((e) => e.uploadCover(M1, png('one')));
    await h.run((e) => e.setStyle({ cover: null }));
    expect(await h.style()).toMatchObject({ cover: null, coverMedia: null });
    expect((await h.account.store.row('collection_media', M1))?.deleted_at).not.toBeNull();
    await h.run((e) => e.undo());
    expect((await h.style()).coverMedia).not.toBeNull();
  });
});

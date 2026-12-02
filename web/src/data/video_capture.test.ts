// vitest:video_capture (WP-10.60): a dropped or pasted video file is a stored `video`: its original
// (video/* sniffed from the bytes, its frame size), a poster frame as its thumbnail and cover
// (never the video), its running time in source_facts, source_kind `video` set by the page. Up to
// 200 MiB; over that, a toast and nothing saved. A file the browser cannot read a frame from is
// still saved, without a poster. Sound, Matroska and any other file stay a `file` with the 50 MiB
// limit; images keep theirs.
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { offlineAccount } from '@/test/account';
import { captureMessages } from '@/ui/capture/useCapture';
import { Capture, fileInputs, MAX_CAPTURE_BYTES, MAX_VIDEO_BYTES } from './capture';
import { posterTime, type VideoFacts, type VideoProbe } from './video_probe';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const MP4 = Uint8Array.from([0, 0, 0, 0x18, ...ascii('ftypmp42'), 0, 0, 0, 0, ...ascii('isom')]);
const OGG = Uint8Array.from([...ascii('OggS'), 0, 2, 0, 0]);
const AVI = Uint8Array.from([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('AVI LIST')]);
const MKV = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88, ...ascii('matroska')]);

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const FACTS: VideoFacts = {
  duration: 12.345,
  width: 1920,
  height: 1080,
  poster: {
    dominantColor: '#334455',
    thumbnail: {
      bytes: JPEG,
      mime: 'image/jpeg',
      sha256: 'a'.repeat(64),
      width: 512,
      height: 288,
    },
  },
};

const file = (bytes: Uint8Array, name: string, type: string) =>
  new File([bytes as Uint8Array<ArrayBuffer>], name, { type });

async function setup(probe: VideoProbe = vi.fn(async () => FACTS)) {
  const { account } = await offlineAccount(uuid7());
  return { account, probe, capture: new Capture(account, undefined, probe) };
}

describe('a video file', () => {
  it('saves as a stored video: original, poster thumbnail as cover, running time', async () => {
    const { account, capture, probe } = await setup();
    // The browser's type is not trusted: the bytes say mp4.
    const { saved, failed } = await capture.save(
      fileInputs([file(MP4, 'Harbour at dusk.mp4', '')]),
      null,
    );
    expect(failed).toEqual([]);
    expect(probe).toHaveBeenCalledWith(expect.any(Blob));
    const item = (await account.store.row('items', saved[0]))!;
    expect(item).toMatchObject({
      type: 'video',
      captured_by: 'web',
      title: 'Harbour at dusk.mp4',
      source_kind: 'video',
      source_kind_by: 'page',
      source_facts: { duration: 12.345 },
      dominant_color: '#334455',
    });
    expect(item.source_url ?? null).toBeNull();
    const assets = await account.store.rowsOfItem('assets', item.id);
    const original = assets.find((a) => a.role === 'original')!;
    const thumb = assets.find((a) => a.role === 'thumbnail')!;
    expect(original).toMatchObject({
      mime: 'video/mp4',
      width: 1920,
      height: 1080,
      bytes: MP4.length,
      bucket: 'originals',
      acquisition: 'import',
      state: 'pending_upload',
      storage_path: `${account.userId}/${original.sha256 as string}`,
    });
    expect(thumb).toMatchObject({
      mime: 'image/jpeg',
      width: 512,
      height: 288,
      bucket: 'derived',
      acquisition: 'page_local_reencoded',
    });
    // The cover is the poster, never the video.
    expect(item.cover_asset_id).toBe(thumb.id);
    expect(Array.from((await account.store.getBytes(original.id as string))!)).toEqual(
      Array.from(MP4),
    );
    expect(Array.from((await account.store.getBytes(thumb.id as string))!)).toEqual(
      Array.from(JPEG),
    );
    // No transcript row: the server makes the job from the stored file.
    expect(await account.store.rows('transcripts')).toEqual([]);
    account.close();
  });

  it('is still saved, without a poster, when no frame can be read', async () => {
    const { account, capture } = await setup(async () => null);
    const { saved } = await capture.save(fileInputs([file(MP4, 'clip.mov', 'video/mp4')]), null);
    const item = (await account.store.row('items', saved[0]))!;
    expect(item.type).toBe('video');
    expect(item.cover_asset_id ?? null).toBeNull();
    expect(item.source_facts ?? null).toBeNull();
    const roles = (await account.store.rowsOfItem('assets', item.id)).map((a) => a.role);
    expect(roles).toEqual(['original']);
    account.close();
  });

  it('keeps a video up to 200 MiB, where other files stop at 50 MiB', async () => {
    const { account, capture } = await setup();
    const big = file(MP4, 'long.mp4', 'video/mp4');
    Object.defineProperty(big, 'size', { value: MAX_CAPTURE_BYTES + 1 });
    const { saved, failed } = await capture.save(fileInputs([big]), null);
    expect(failed).toEqual([]);
    expect(saved.length).toBe(1);
    account.close();
  });

  it('saves nothing over 200 MiB, and says so', async () => {
    const { account, capture, probe } = await setup();
    const huge = file(MP4, 'huge.mp4', 'video/mp4');
    Object.defineProperty(huge, 'size', { value: MAX_VIDEO_BYTES + 1 });
    const result = await capture.save(fileInputs([huge]), null);
    expect(result.saved).toEqual([]);
    expect(result.failed.map((f) => [f.name, f.reason])).toEqual([['huge.mp4', 'video_too_large']]);
    expect(probe).not.toHaveBeenCalled();
    expect(await account.store.rows('items')).toEqual([]);
    expect(await account.store.rows('assets')).toEqual([]);
    expect(captureMessages(result, null, true)).toEqual({
      saved: null,
      failed: t('capture.videoTooLarge', { name: 'huge.mp4' }),
    });
    account.close();
  });

  it('keeps sound, Matroska and other files as files', async () => {
    const { account, capture, probe } = await setup();
    const { saved } = await capture.save(
      fileInputs([
        file(OGG, 'song.ogg', 'audio/ogg'),
        file(AVI, 'old.avi', 'video/x-msvideo'),
        file(MKV, 'film.mkv', 'video/x-matroska'),
      ]),
      null,
    );
    const types = await Promise.all(
      saved.map(async (id) => (await account.store.row('items', id))?.type),
    );
    expect(types).toEqual(['file', 'file', 'file']);
    expect(probe).not.toHaveBeenCalled();
    account.close();
  });
});

describe('which files are videos', () => {
  it('takes Ogg only as video/ogg, and never what the browser calls an image', async () => {
    const { account, capture } = await setup();
    const { saved } = await capture.save(
      fileInputs([
        file(OGG, 'clip.ogv', 'video/ogg'),
        file(OGG, 'mystery.ogg', ''),
        file(MP4, 'raw.cr3', 'image/x-canon-cr3'),
      ]),
      null,
    );
    const types = await Promise.all(
      saved.map(async (id) => (await account.store.row('items', id))?.type),
    );
    expect(types).toEqual(['video', 'file', 'image']);
    account.close();
  });
});

describe('the poster frame', () => {
  it('is 1 s in, or 10% of a shorter video', () => {
    expect(posterTime(120)).toBe(1);
    expect(posterTime(4)).toBeCloseTo(0.4);
    expect(posterTime(null)).toBe(0);
    expect(posterTime(Infinity)).toBe(0);
  });
});

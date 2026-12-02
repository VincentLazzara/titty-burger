// vitest:video (WP-10.60): which videos are stored (a video/* original on a `video`, or on an
// older `file`), the player of a linked YouTube or Vimeo video (built from the parsed id only),
// what can play here, the running time from source_facts and the video types sniffed from bytes.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import {
  captureVideoMime,
  embedSrc,
  factDuration,
  linkedEmbed,
  MAX_VIDEO_BYTES,
  playable,
  sniffVideoMime,
  storedVideo,
  videoSeconds,
} from './video';

const row = (fields: Partial<Row>) => ({ id: 'i1', ...fields }) as Row;
const original = (mime: string, fields: Partial<Row> = {}) =>
  row({ id: `a-${mime}`, role: 'original', mime, state: 'uploaded', deleted_at: null, ...fields });

describe('storedVideo', () => {
  it('is a video’s or a file’s video/* original, uploaded or not', () => {
    const mp4 = original('video/mp4');
    expect(storedVideo(row({ type: 'video' }), [mp4])).toBe(mp4);
    expect(storedVideo(row({ type: 'file' }), [mp4])).toBe(mp4);
    const pending = original('video/webm', { state: 'pending_upload' });
    expect(storedVideo(row({ type: 'video' }), [pending])).toBe(pending);
  });

  it('is a video’s sound-only original too (status counts any original), never a file’s', () => {
    const m4a = original('audio/mp4');
    expect(storedVideo(row({ type: 'video' }), [m4a])).toBe(m4a);
    expect(storedVideo(row({ type: 'file' }), [m4a])).toBeNull();
  });

  it('is nothing for a linked video, a picture, a deleted file or another type', () => {
    expect(storedVideo(row({ type: 'video' }), [])).toBeNull();
    expect(storedVideo(row({ type: 'video' }), undefined)).toBeNull();
    expect(storedVideo(row({ type: 'video' }), [original('image/jpeg')])).toBeNull();
    expect(storedVideo(row({ type: 'file' }), [original('application/pdf')])).toBeNull();
    expect(
      storedVideo(row({ type: 'video' }), [original('video/mp4', { deleted_at: 'x' })]),
    ).toBeNull();
    expect(
      storedVideo(row({ type: 'video' }), [{ ...original('video/mp4'), role: 'thumbnail' }]),
    ).toBeNull();
    expect(storedVideo(row({ type: 'image' }), [original('video/mp4')])).toBeNull();
  });
});

describe('linkedEmbed', () => {
  const yt = (id: string) => ({
    provider: 'youtube',
    id,
    src: `https://www.youtube-nocookie.com/embed/${id}`,
  });
  it('reads YouTube watch, youtu.be, shorts, live and embed addresses', () => {
    expect(linkedEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toEqual(
      yt('dQw4w9WgXcQ'),
    );
    expect(linkedEmbed('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual(yt('dQw4w9WgXcQ'));
    expect(linkedEmbed('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual(yt('dQw4w9WgXcQ'));
    expect(linkedEmbed('https://youtu.be/dQw4w9WgXcQ?si=abc')).toEqual(yt('dQw4w9WgXcQ'));
    expect(linkedEmbed('https://www.youtube.com/shorts/abcDEF_1234')).toEqual(yt('abcDEF_1234'));
    expect(linkedEmbed('https://www.youtube.com/live/abcDEF-1234')).toEqual(yt('abcDEF-1234'));
    expect(linkedEmbed('https://www.youtube.com/embed/dQw4w9WgXcQ')).toEqual(yt('dQw4w9WgXcQ'));
  });

  it('reads Vimeo addresses', () => {
    const vm = {
      provider: 'vimeo',
      id: '76979871',
      src: 'https://player.vimeo.com/video/76979871',
    };
    expect(linkedEmbed('https://vimeo.com/76979871')).toEqual(vm);
    expect(linkedEmbed('https://player.vimeo.com/video/76979871?h=x')).toEqual(vm);
  });

  it('is null for anything else, and never builds a player from an odd id', () => {
    for (const url of [
      null,
      '',
      'not a url',
      'javascript:alert(1)',
      'https://www.youtube.com/',
      'https://www.youtube.com/@channel',
      'https://www.youtube.com/watch',
      'https://www.youtube.com/watch?v=a%22onload%3D',
      'https://www.youtube.com/watch?v=../../x',
      'https://youtu.be/',
      'https://evil.example/watch?v=dQw4w9WgXcQ',
      'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
      'https://vimeo.com/channels/staffpicks',
      'https://vimeo.com/123abc',
      'https://www.loom.com/share/abc',
    ]) {
      expect(linkedEmbed(url), String(url)).toBeNull();
    }
  });

  it('starts a player at a time, playing when asked', () => {
    const y = linkedEmbed('https://youtu.be/dQw4w9WgXcQ')!;
    expect(embedSrc(y)).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(embedSrc(y, { start: 61.8, autoplay: true })).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=61',
    );
    const v = linkedEmbed('https://vimeo.com/76979871')!;
    expect(embedSrc(v, { start: 90, autoplay: true })).toBe(
      'https://player.vimeo.com/video/76979871?autoplay=1#t=90s',
    );
  });
});

describe('playable', () => {
  it('is a stored video, or a YouTube or Vimeo video', () => {
    expect(playable(row({ type: 'video' }), [original('video/mp4')])).toBe(true);
    expect(playable(row({ type: 'file' }), [original('video/mp4')])).toBe(true);
    expect(playable(row({ type: 'video', source_url: 'https://youtu.be/dQw4w9WgXcQ' }), [])).toBe(
      true,
    );
    expect(playable(row({ type: 'video', source_url: 'https://www.loom.com/share/x' }), [])).toBe(
      false,
    );
    // A film's page is not a video of its own.
    expect(
      playable(row({ type: 'bookmark', source_url: 'https://youtu.be/dQw4w9WgXcQ' }), []),
    ).toBe(false);
  });
});

describe('durations', () => {
  it('reads source_facts.duration in whole seconds', () => {
    expect(videoSeconds(row({ source_facts: { duration: 245.6 } }))).toBe(246);
    expect(videoSeconds(row({ source_facts: { duration: '12' } }))).toBe(12);
    expect(videoSeconds(row({ source_facts: { duration: 0 } }))).toBeNull();
    expect(videoSeconds(row({ source_facts: null }))).toBeNull();
    expect(videoSeconds(row({ source_duration: 30 }))).toBeNull();
  });

  it('stores at most 3 decimals', () => {
    expect(factDuration(12.3456789)).toBe(12.346);
    expect(factDuration(Number.NaN)).toBeNull();
    expect(factDuration(Infinity)).toBeNull();
    expect(factDuration(0)).toBeNull();
  });

  it('caps a stored video at 200 MiB', () => {
    expect(MAX_VIDEO_BYTES).toBe(209715200);
  });
});

describe('sniffVideoMime', () => {
  const bytes = (...parts: (string | number[])[]) =>
    Uint8Array.from(
      parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
    );
  it('knows mp4, QuickTime, WebM and Ogg by their first bytes', () => {
    expect(sniffVideoMime(bytes([0, 0, 0, 0x20], 'ftypisom', [0, 0, 2, 0]))).toBe('video/mp4');
    expect(sniffVideoMime(bytes([0, 0, 0, 0x18], 'ftypmp42'))).toBe('video/mp4');
    expect(sniffVideoMime(bytes([0, 0, 0, 0x14], 'ftypqt  '))).toBe('video/quicktime');
    expect(sniffVideoMime(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], 'webm'))).toBe(
      'video/webm',
    );
    expect(sniffVideoMime(bytes('OggS', [0, 2]))).toBe('video/ogg');
  });

  it('is the extension’s allowlist: an unknown brand or a bare QuickTime atom is not one', () => {
    expect(sniffVideoMime(bytes([0, 0, 0, 0x20], 'ftypcrx '))).toBeNull();
    expect(sniffVideoMime(bytes([0, 0, 0, 8], 'wide'))).toBeNull();
    expect(sniffVideoMime(bytes([0, 0, 0, 8], 'moov'))).toBeNull();
  });

  it('skips what the browser calls an image, and takes Ogg only as video/ogg (capture)', () => {
    const mp4 = bytes([0, 0, 0, 0x20], 'ftypisom');
    const ogg = bytes('OggS', [0, 2]);
    expect(captureVideoMime(mp4, '')).toBe('video/mp4');
    expect(captureVideoMime(mp4, 'video/mp4')).toBe('video/mp4');
    expect(captureVideoMime(mp4, 'image/x-canon-cr3')).toBeNull();
    expect(captureVideoMime(mp4, 'image/heif')).toBeNull();
    expect(captureVideoMime(ogg, 'video/ogg')).toBe('video/ogg');
    expect(captureVideoMime(ogg, '')).toBeNull();
    expect(captureVideoMime(ogg, 'application/ogg')).toBeNull();
  });

  it('is null for sound, still pictures, Matroska and anything else', () => {
    expect(sniffVideoMime(bytes([0, 0, 0, 0x20], 'ftypM4A '))).toBeNull();
    expect(sniffVideoMime(bytes([0, 0, 0, 0x20], 'ftypavif'))).toBeNull();
    expect(sniffVideoMime(bytes([0, 0, 0, 0x20], 'ftypheic'))).toBeNull();
    expect(
      sniffVideoMime(bytes([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88], 'matroska')),
    ).toBeNull();
    expect(sniffVideoMime(bytes('%PDF-1.4'))).toBeNull();
    expect(sniffVideoMime(bytes([0x89], 'PNG'))).toBeNull();
    expect(sniffVideoMime(new Uint8Array(0))).toBeNull();
  });
});

// vitest:file_rules (WP-10.61 review): the file rules the extension and the web library share
// (file_rules.ts), and where the extension's drop keeps its own (file_capture.ts): a file the
// browser calls audio is never a video there, and a title is stored trimmed and clipped.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileKind, fileTitle } from './file_capture';
import { captureVideoMime, isMachineName, MACHINE_NAME, personTitle } from './file_rules';

const CLIP = new Uint8Array(
  readFileSync(new URL('../../e2e/fixtures/clip.mp4', import.meta.url)).subarray(0, 64),
);
const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

describe('captureVideoMime', () => {
  it('the sniffer, never an image, an Ogg only when it says video/ogg', () => {
    expect(captureVideoMime(CLIP, 'video/mp4')).toBe('video/mp4');
    expect(captureVideoMime(CLIP, '')).toBe('video/mp4');
    expect(captureVideoMime(CLIP, 'image/heic')).toBeNull();
    expect(captureVideoMime(OGG, 'audio/ogg')).toBeNull();
    expect(captureVideoMime(OGG, 'VIDEO/OGG')).toBe('video/ogg');
    expect(captureVideoMime(PNG, '')).toBeNull();
    // The shared rule takes an mp4 the browser calls audio as a video (the web library's capture).
    expect(captureVideoMime(CLIP, 'audio/mp4')).toBe('video/mp4');
  });
});

describe('machine names', () => {
  it('hashes and ids, with an optional extension, are not titles', () => {
    expect(isMachineName(' 8d405a978a269c3f8d405a978a269c3f.jpg ')).toBe(true);
    expect(isMachineName('sha256-8d405a978a269c3f8d405a978a269c3f8d405a978a269c3f')).toBe(true);
    expect(isMachineName('0199d000-0000-7000-8000-0000000000aa.png')).toBe(true);
    expect(isMachineName('Invoice March.pdf')).toBe(false);
    expect(MACHINE_NAME.test('8d405a978a269c3f')).toBe(false);
    expect(personTitle('  Walnut table ')).toBe('  Walnut table ');
    expect(personTitle('8d405a978a269c3f8d405a978a269c3f')).toBeNull();
    expect(personTitle('   ')).toBeNull();
    expect(personTitle(3)).toBeNull();
  });
});

describe('the extension’s drop (file_capture.ts)', () => {
  it('a file the browser calls audio stays a file; an image by type or bytes', () => {
    expect(fileKind('audio/mp4', CLIP)).toEqual({ kind: 'file', mime: 'audio/mp4' });
    expect(fileKind('video/mp4', CLIP)).toEqual({ kind: 'video', mime: 'video/mp4' });
    expect(fileKind('image/png', PNG)).toEqual({ kind: 'image', mime: 'image/png' });
    expect(fileKind('', PNG)).toEqual({ kind: 'image', mime: 'image/png' });
    expect(fileKind('', new Uint8Array([1, 2, 3]))).toEqual({
      kind: 'file',
      mime: 'application/octet-stream',
    });
  });

  it('a title is stored trimmed and at most 500 characters', () => {
    expect(fileTitle('  Invoice March.pdf ')).toBe('Invoice March.pdf');
    expect(fileTitle('x'.repeat(600))).toHaveLength(500);
    expect(fileTitle('8d405a978a269c3f8d405a978a269c3f.bin')).toBeNull();
    expect(fileTitle('')).toBeNull();
  });
});

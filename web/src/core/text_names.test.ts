// vitest:text_names: a machine name (a content hash or id as a file name) is never shown as a title.
import { describe, expect, it } from 'vitest';
import { displayTitle, isMachineName, personTitle } from './text';

describe('isMachineName', () => {
  it.each([
    '8d405a978a269c3f1b2e4d5c6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7',
    '8d405a978a269c3f1b2e4d5c6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7.jpg',
    '30D0CD801452AAAA0000111122223333.png',
    'sha256-30d0cd801452aaaa0000111122223333444455556666777788889999aaaabbbb.webp',
    '0192f3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b.heic',
    '  8d405a978a269c3f1b2e4d5c6a7b8c9d.jpeg  ',
  ])('%s is a machine name', (name) => expect(isMachineName(name)).toBe(true));

  it.each(['Bathroom sink.jpg', 'IMG_2041.HEIC', 'cafe', 'deadbeef', 'Report 2026.pdf', ''])(
    '%s is a person name',
    (name) => expect(isMachineName(name)).toBe(false),
  );
});

describe('personTitle', () => {
  it('drops a machine name, keeps others', () => {
    expect(personTitle('8d405a978a269c3f1b2e4d5c6a7b8c9d.jpg')).toBeNull();
    expect(personTitle('Restroom sign')).toBe('Restroom sign');
    expect(personTitle(null)).toBeNull();
    expect(personTitle(42)).toBeNull();
  });
});

describe('displayTitle', () => {
  const hash = '8d405a978a269c3f1b2e4d5c6a7b8c9d0e1f2a3b.jpg';
  it('keeps a person title', () => expect(displayTitle({ title: 'Sink' })).toBe('Sink'));
  it('gives the source host for a machine name', () => {
    expect(displayTitle({ title: hash, source_url: 'https://www.ikea.com/p/1' })).toBe('ikea.com');
    expect(displayTitle({ title: hash, source_domain: 'cb2.com' })).toBe('cb2.com');
  });
  it('is null for no title, blank or a machine name without a source', () => {
    expect(displayTitle({ title: null })).toBeNull();
    expect(displayTitle({ title: '  ' })).toBeNull();
    expect(displayTitle({ title: hash })).toBeNull();
    expect(displayTitle({ title: hash, source_url: 'not a url' })).toBeNull();
  });
});

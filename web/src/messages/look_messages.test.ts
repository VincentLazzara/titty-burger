// The catalog keys WP-10.27 builds by family (07 §8.3): a name for every backdrop and preset,
// every texture, card face, kind of item, caption style and spacing Customize offers, and the
// words of the Live switch.
import { describe, expect, it } from 'vitest';
import { CAPTION_STYLES, FACE_IDS, FACE_KINDS, SPACING_IDS } from '@/core/page/faces';
import { BACKDROPS, LIVE_MOTIONS, PRESETS, TEXTURES } from '@/core/page/style';
import { hasMessage, t } from './t';

describe('look messages', () => {
  it('has every key of the families the looks build', () => {
    const families: [string, readonly string[]][] = [
      ['page.backdrop', Object.keys(BACKDROPS)],
      ['customize.texture', TEXTURES],
      ['customize.face', FACE_IDS],
      ['customize.kind', FACE_KINDS],
      ['customize.caption', CAPTION_STYLES],
      ['customize.spacing', SPACING_IDS],
      ['customize.motion', LIVE_MOTIONS],
      [
        'customize',
        ['background', 'texture', 'cards', 'cardsHint', 'frame', 'captions', 'spacing'],
      ],
      ['customize', ['document', 'live', 'liveHint', 'liveBadge', 'captionDefault']],
    ];
    const missing = families.flatMap(([prefix, values]) =>
      values.map((v) => `${prefix}.${v}`).filter((k) => !hasMessage(k)),
    );
    expect(missing).toEqual([]);
  });

  it('names every preset', () => {
    const missing = PRESETS.map((p) => p.name).filter((k) => !hasMessage(k));
    expect(missing).toEqual([]);
  });

  it('keeps the labels the e2e suites use', () => {
    expect(t('page.customize')).toBe('Customize');
    expect(t('customize.face.polaroid')).toBe('Polaroid');
    expect(t('customize.texture.diagonal')).toBe('Hatch');
  });
});

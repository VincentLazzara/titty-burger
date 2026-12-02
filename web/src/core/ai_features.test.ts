// vitest:ai_features (WP-10.52): the switches read from user_settings, and the write a flip makes.
import { describe, expect, it } from 'vitest';
import { AI_FEATURES, ALL_ON, aiFeaturePatch, aiFeaturesOf } from './ai_features';

describe('AI switches', () => {
  it('are all on without a row, a map or a key', () => {
    expect(aiFeaturesOf(null)).toEqual(ALL_ON);
    expect(aiFeaturesOf({ id: 'u' })).toEqual(ALL_ON);
    expect(aiFeaturesOf({ id: 'u', ai_features: {} })).toEqual(ALL_ON);
    for (const k of AI_FEATURES) expect(ALL_ON[k]).toBe(true);
  });

  it('read false as off, anything else as on', () => {
    const f = aiFeaturesOf({
      id: 'u',
      ai_features: { names: false, note_tags: true, note_tidy: 'x' },
    });
    expect(f.names).toBe(false);
    expect(f.note_tags).toBe(true);
    expect(f.note_tidy).toBe(true);
  });

  it('turning one on stamps when, turning it off writes false', () => {
    const at = new Date('2026-11-13T05:00:00Z');
    expect(aiFeaturePatch('names', true, at)).toEqual({
      names: true,
      names_on_at: '2026-11-13T05:00:00.000Z',
    });
    expect(aiFeaturePatch('note_tidy', false)).toEqual({ note_tidy: false });
  });
});

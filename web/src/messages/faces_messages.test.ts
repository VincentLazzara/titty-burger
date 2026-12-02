// The card faces' message families (WP-10.22, 07 §8.3): every key the faces build from a value
// exists in the catalog, and the keys they name literally say what the faces need.
import { describe, expect, it } from 'vitest';
import { hasMessage, t } from './t';

describe('card face messages', () => {
  it('has the saved date’s words (R-21)', () => {
    for (const key of ['today', 'yesterday', 'daysAgo', 'on'])
      expect(hasMessage(`card.saved.${key}`), key).toBe(true);
    expect(t('card.saved.daysAgo', { n: 3 })).toBe('Saved 3 days ago');
    expect(t('card.saved.on', { date: 'Nov 3' })).toBe('Saved Nov 3');
  });

  it('has the placard’s back and inventory line (R-22)', () => {
    for (const key of ['note', 'noNote', 'source', 'saved', 'type'])
      expect(hasMessage(`face.back.${key}`), key).toBe(true);
    expect(t('face.inventory', { label: 'Bleep', date: '2026.11.03' })).toBe(
      'Bleep · Saved 2026.11.03',
    );
    expect(t('face.day', { day: 'Nov 3', kind: 'Note' })).toBe('Nov 3 · Note');
  });

  it('has the hover bar’s ⓘ and Restore (R-22, audit #58)', () => {
    for (const key of ['card.flip', 'card.unflip', 'card.restore'])
      expect(hasMessage(key), key).toBe(true);
  });

  it('has the faces’ other words', () => {
    for (const key of ['face.from', 'face.lot', 'face.note', 'face.quote'])
      expect(hasMessage(key), key).toBe(true);
  });
});

// The message families of track E (WP-10.25, 07 §8.3): note.*, notebook.*, sketch.*, overlay.*.
// Keys the notebook builds at run time (inserts, picture failures, tools and inks, plurals) are
// checked here.
import { describe, expect, it } from 'vitest';
import { SKETCH_INKS, SKETCH_TOOLS } from '@/core/notes/sketch';
import { NOTEBOOK_INSERTS } from '@/ui/notebook/blocks';
import { hasMessage, t } from './t';

describe('notebook messages', () => {
  it('has every key the notebook builds', () => {
    const keys = [
      ...NOTEBOOK_INSERTS.flatMap((id) => [
        `notebook.insert.${id}`,
        `notebook.insert.${id}Hint`,
        `notebook.insert.${id}Keywords`,
      ]),
      ...['not_image', 'too_large', 'unreadable', 'failed'].map((r) => `notebook.image.${r}`),
      ...SKETCH_TOOLS.map((id) => `sketch.${id}`),
      ...SKETCH_INKS.map((id) => `sketch.ink.${id}`),
      'notebook.saving',
      'notebook.saved',
      'notebook.expand',
      'notebook.collapse',
      'notebook.open',
      'notebook.placeholder',
      'notebook.placeholder.heading',
      'notebook.emptyLine',
      'notebook.titleLabel',
      'notebook.titlePlaceholder',
      'notebook.todo',
      'notebook.dragHandle',
      'notebook.image.loading',
      'notebook.image.missing',
      'notebook.image.pick',
      'sketch.label',
      'sketch.tools',
      'sketch.tool',
      'sketch.inks',
      'sketch.undo',
      'sketch.redo',
      'sketch.done',
      'sketch.cancel',
      'sketch.edit',
      'sketch.resize',
      'sketch.failed',
      'sketch.missing',
      'overlay.showDetails',
      'overlay.hideDetails',
      'overlay.showItem',
      'note.title',
      'note.placeholder',
      'note.conflictBody',
      'note.keep',
      'note.combine',
    ];
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
  });

  it('says the save state and counts strokes', () => {
    expect(t('notebook.saving')).toBe('Saving…');
    expect(t('notebook.saved')).toBe('Saved');
    expect(t('sketch.canvas', { count: 1 })).toBe('Drawing area, 1 stroke');
    expect(t('sketch.canvas', { count: 3 })).toBe('Drawing area, 3 strokes');
    expect(t('note.conflict', { count: 2 })).toBe('2 versions of this note');
  });
});

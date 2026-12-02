// The catalog keys WP-10.24 reads (07 §8.3): the stack tile, sheet and actions, the drop targets
// of a drag, the batch bar's and the context menu's stack items, with their counts filled.
import { describe, expect, it } from 'vitest';
import { hasMessage, t } from './t';

describe('stack and drag messages', () => {
  it('has every key of the families the stacks and drags read', () => {
    const families: [string, readonly string[]][] = [
      [
        'stack',
        [
          'addTo',
          'added',
          'count',
          'cover',
          'create',
          'created',
          'deleteAction',
          'deleteAll',
          'deleteBody',
          'deleteTitle',
          'deleted',
          'gone',
          'members',
          'moveHint',
          'name',
          'namePlaceholder',
          'of',
          'open',
          'promote',
          'promoteAction',
          'promoteDescription',
          'promoted',
          'remove',
          'removed',
          'undo',
          'unstack',
          'unstacked',
        ],
      ],
      ['drag', ['addTo', 'added', 'already', 'items', 'undo', 'undone']],
      ['batch', ['createStack', 'removeFromStack']],
      ['menu', ['open', 'tag', 'createStack', 'removeFromStack']],
    ];
    const missing = families.flatMap(([prefix, values]) =>
      values.map((v) => `${prefix}.${v}`).filter((k) => !hasMessage(k)),
    );
    expect(missing).toEqual([]);
  });

  it('fills names and counts', () => {
    expect(t('stack.of', { count: 5 })).toBe('Stack of 5');
    expect(t('drag.added', { count: 3, name: 'Lisbon trip' })).toBe('Added 3 items to Lisbon trip');
    expect(t('drag.addTo', { name: 'Lisbon trip' })).toBe('Add to Lisbon trip');
    expect(t('menu.removeFromStack', { name: '@nasa' })).toBe('Remove from @nasa');
    expect(t('stack.created', { count: 2 })).toBe('Stacked 2 items');
  });
});

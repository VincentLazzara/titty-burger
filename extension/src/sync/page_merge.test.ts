// WP-10.14 (ADR-0013 §3, docs/dev-plan/02 §7): collection pages in the engine's merge lists.
// page_blocks.block_props merges per key like the other map fields, and collection_places are
// children of their item, so a local purge removes them. The two-browser behavior is the
// scenario collection_page_two_browsers.
import { describe, expect, it } from 'vitest';
import { CHILD_ENTITIES, MAP_FIELDS, itemOf, overlay, type Change, type Row } from './merge';

const NOW = '2026-11-07T12:00:00.000Z';
const v = (ms: number, device: string) => `${String(ms).padStart(15, '0')}:00000:${device}`;

function upsert(fields: Record<string, unknown>, versions: Record<string, string>): Change {
  return {
    client_change_id: 'c',
    entity: 'page_blocks',
    id: 'row1',
    op: 'upsert',
    fields,
    versions,
  };
}

describe('collection pages in the merge rules', () => {
  const row: Row = {
    id: 'row1',
    kind: 'row',
    block_props: { title: 'Living room', layout: 'row' },
    field_versions: { 'block_props.title': v(1, 'a'), 'block_props.layout': v(1, 'a') },
  };

  it('treats block_props as a map field', () => {
    expect(MAP_FIELDS.has('block_props')).toBe(true);
  });

  it('merges different props of one block from two browsers', () => {
    const fromA = overlay(
      row,
      upsert({ block_props: { subtitle: 'By the window' } }, { 'block_props.subtitle': v(2, 'a') }),
      NOW,
    );
    const both = overlay(
      fromA,
      upsert({ block_props: { layout: 'grid' } }, { 'block_props.layout': v(2, 'b') }),
      NOW,
    );
    expect(both.block_props).toEqual({
      title: 'Living room',
      layout: 'grid',
      subtitle: 'By the window',
    });
  });

  it('keeps the newer value of one prop and removes a prop set to null', () => {
    const newer = overlay(
      row,
      upsert({ block_props: { layout: 'grid' } }, { 'block_props.layout': v(3, 'b') }),
      NOW,
    );
    const older = overlay(
      newer,
      upsert({ block_props: { layout: 'film', title: null } }, { block_props: v(2, 'a') }),
      NOW,
    );
    expect(older.block_props).toEqual({ layout: 'grid' });
    expect(older.field_versions?.['block_props.title']).toBe(v(2, 'a'));
  });

  it('purges places with their item', () => {
    expect(CHILD_ENTITIES).toContain('collection_places');
    expect(CHILD_ENTITIES).not.toContain('page_blocks');
    expect(itemOf('collection_places', { collection_id: 'c', item_id: 'lamp' })).toBe('lamp');
  });
});

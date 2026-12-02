// A small library with nested collections for tests (ADR-0018): named refs to ids, and rows.
import type { Row } from '@saver/extension/sync/merge';
import { buildHierarchy } from '@/core/hierarchy';
import { placeId } from '@/core/page/ids';
import { LibraryIndex } from '@/core/scope';

/** A uuid7-shaped id per ref, ordered as the refs are listed. */
export class TreeRefs {
  private readonly ids = new Map<string, string>();
  id(ref: string): string {
    let v = this.ids.get(ref);
    if (!v) {
      const n = this.ids.size + 1;
      v = `0192f0c3-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
      this.ids.set(ref, v);
    }
    return v;
  }
}

export interface TreeSpec {
  /** ref -> parent ref (null: root), in sibling order. */
  collections: [string, string | null][];
  /** item ref -> its collections; listed oldest first. */
  items: [string, string[], Partial<Row>?][];
}

export function treeLibrary(spec: TreeSpec, refs = new TreeRefs()) {
  const collections = spec.collections.map(([ref, parent], i) => ({
    id: refs.id(ref),
    name: ref,
    parent_id: parent ? refs.id(parent) : null,
    sort_key: String.fromCharCode(66 + i),
    deleted_at: null,
  }));
  const items: Row[] = [];
  const memberships: Row[] = [];
  spec.items.forEach(([ref, cs, extra], i) => {
    items.push({
      id: refs.id(ref),
      type: 'image',
      title: ref,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      deleted_at: null,
      ...extra,
    });
    for (const c of cs) {
      memberships.push({
        id: refs.id(`${ref}@${c}`),
        item_id: refs.id(ref),
        collection_id: refs.id(c),
        deleted_at: null,
      });
    }
  });
  const index = new LibraryIndex({
    items,
    collections,
    item_collections: memberships,
    item_tags: [],
    reading_content: [],
  });
  return { refs, index, h: index.hierarchy, rows: { collections, items, memberships } };
}

export function linkPlace(refs: TreeRefs, page: string, item: string, o: Partial<Row> = {}): Row {
  return {
    id: placeId(refs.id(page), refs.id(item)),
    collection_id: refs.id(page),
    item_id: refs.id(item),
    block_id: null,
    sort_key: null,
    featured: true,
    ...o,
  };
}

export { buildHierarchy };

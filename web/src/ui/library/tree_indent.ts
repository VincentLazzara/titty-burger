// The indent of a collection in a picker or menu by its depth in the tree (ADR-0018 §2): one rem a
// level after `base`, drawn to 6 levels (deeper levels keep the sixth level's indent).
import type { CSSProperties } from 'react';
import type { LibraryIndex } from '@/core/scope';

export const MAX_DRAWN_DEPTH = 6;

export function treeIndent(index: LibraryIndex, id: string, base = 0.5): CSSProperties | undefined {
  const depth = Math.min(Math.max(index.hierarchy?.depth(id) ?? 0, 0), MAX_DRAWN_DEPTH);
  return depth ? { paddingInlineStart: `${base + depth}rem` } : undefined;
}

/** The direct parent's name, for "in Apartment". */
export function parentName(index: LibraryIndex, id: string): string | null {
  const p = index.hierarchy.parentOf(id);
  return p ? ((index.collectionById.get(p)?.name as string | undefined) ?? null) : null;
}

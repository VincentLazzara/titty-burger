// The read hierarchy of collections (ADR-0018 §1): one module, any depth. Pure: rows in, tree out.
//
// A collection's parent is `parent_id`. The effective tree is what every reader shows:
//  - a deleted collection (deleted_at set) or one without a name is not in the tree;
//  - a collection whose parent is missing, deleted or itself is a root;
//  - a collection on a cycle (two devices each nesting one under the other while offline) is a
//    root. The guard is a visited set, never a depth count. Writers refuse a cycle and a nest past
//    the server's bound (`nestError`, MAX_COLLECTION_DEPTH).
// Siblings order by `sort_key` bytewise, then id, as SaverCore's `orderedCollections`.
import type { Row } from '@saver/extension/sync/merge';
import { compareKeys } from './sortKey';

/**
 * The deepest level the server takes (0031 `collection_nesting_error`): a root is depth 0 and no
 * collection may end deeper than this. A safety bound for the server and the Mac, not a product
 * limit; the read rule has none.
 */
export const MAX_COLLECTION_DEPTH = 32;

/** Why a nest is refused: a cycle (itself or below it), past the depth bound, or no such collection. */
export type NestError = 'cycle' | 'too_deep' | 'missing';

export interface TreeEntry {
  row: Row;
  depth: number;
  hasChildren: boolean;
}

export interface Hierarchy {
  has(id: string): boolean;
  get(id: string): Row | undefined;
  /** Null for a root, a missing or deleted parent, or a cycle member. */
  parentOf(id: string): string | null;
  /** Live, by sort_key then id; `null` gives the roots. */
  children(id: string | null): Row[];
  /** Nearest first, root last; never includes id. */
  ancestors(id: string): string[];
  /** Depth first, sibling order; never includes id. */
  descendants(id: string): string[];
  /** The collection and every collection below it. */
  subtree(id: string): Set<string>;
  /** Root .. id (breadcrumbs); empty for an unknown id. */
  path(id: string): Row[];
  /** Root = 0; -1 for an unknown id. */
  depth(id: string): number;
  /** `a` is a strict ancestor of `b`. */
  isAncestor(a: string, b: string): boolean;
  /** Levels below the collection: 0 for a leaf, -1 for an unknown id. */
  height(id: string): number;
  /** Why `id` may not move under `parentId` (null: top level); null when it may. */
  nestError(id: string, parentId: string | null): NestError | null;
  /** `nestError(id, parentId) === null`. */
  canNest(id: string, parentId: string | null): boolean;
  /** A new collection fits under `parentId` (null: top level) within the depth bound. */
  canHoldChild(parentId: string | null): boolean;
  /** Depth-first tree order (sidebar, pickers, the Mac flatten rule). */
  ordered(): TreeEntry[];
  /** `ordered()` without the subtrees of collapsed ids (a collapsed id still shows). */
  visible(collapsed: ReadonlySet<string>): TreeEntry[];
  /** The item's nearest member collection in rootId's subtree (rootId itself first), tree order on ties. */
  homeIn(itemId: string, rootId: string): string | null;
}

const bySibling = (a: Row, b: Row) =>
  compareKeys(String(a.sort_key ?? ''), String(b.sort_key ?? '')) || compareKeys(a.id, b.id);

/**
 * The parent a collection row names as stored (its `parent_id`), not the effective one: for a check
 * that compares a row with what was written to it (the library's undo, ui/library/undo.ts).
 */
export function storedParent(row: Row): string | null {
  return (row.parent_id as string | null | undefined) ?? null;
}

/** `memberships`: item id to the ids of the live collections it is a direct member of. */
export function buildHierarchy(
  collections: Iterable<Row>,
  memberships: ReadonlyMap<string, Iterable<string>> = new Map(),
): Hierarchy {
  return new Tree(collections, memberships);
}

class Tree implements Hierarchy {
  private readonly byId = new Map<string, Row>();
  private readonly parent = new Map<string, string | null>();
  private readonly kids = new Map<string | null, Row[]>();
  private orderCache: TreeEntry[] | null = null;
  private readonly rank = new Map<string, number>();

  constructor(
    rows: Iterable<Row>,
    private readonly memberships: ReadonlyMap<string, Iterable<string>>,
  ) {
    for (const row of rows) {
      if (row.deleted_at != null || row.name == null) continue;
      this.byId.set(row.id, row);
    }
    for (const [id, row] of this.byId) {
      const p = (row.parent_id as string | null | undefined) ?? null;
      this.parent.set(id, p !== null && p !== id && this.byId.has(p) ? p : null);
    }
    this.cutCycles();
    for (const [id, p] of this.parent) {
      const list = this.kids.get(p);
      if (list) list.push(this.byId.get(id)!);
      else this.kids.set(p, [this.byId.get(id)!]);
    }
    for (const list of this.kids.values()) list.sort(bySibling);
  }

  /** Every collection on a cycle becomes a root; those hanging off a cycle keep their parent. */
  private cutCycles(): void {
    const done = new Set<string>();
    for (const start of this.byId.keys()) {
      const trail: string[] = [];
      const onTrail = new Set<string>();
      let cur: string | null = start;
      while (cur !== null && !done.has(cur) && !onTrail.has(cur)) {
        trail.push(cur);
        onTrail.add(cur);
        cur = this.parent.get(cur) ?? null;
      }
      if (cur !== null && onTrail.has(cur)) {
        for (const id of trail.slice(trail.indexOf(cur))) this.parent.set(id, null);
      }
      for (const id of trail) done.add(id);
    }
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get(id: string): Row | undefined {
    return this.byId.get(id);
  }

  parentOf(id: string): string | null {
    return this.parent.get(id) ?? null;
  }

  children(id: string | null): Row[] {
    return this.kids.get(id) ?? [];
  }

  ancestors(id: string): string[] {
    const out: string[] = [];
    for (let p = this.parentOf(id); p !== null; p = this.parentOf(p)) out.push(p);
    return out;
  }

  descendants(id: string): string[] {
    const out: string[] = [];
    const walk = (p: string) => {
      for (const c of this.children(p)) {
        out.push(c.id);
        walk(c.id);
      }
    };
    if (this.byId.has(id)) walk(id);
    return out;
  }

  subtree(id: string): Set<string> {
    if (!this.byId.has(id)) return new Set();
    return new Set([id, ...this.descendants(id)]);
  }

  path(id: string): Row[] {
    const self = this.byId.get(id);
    if (!self) return [];
    return [
      ...this.ancestors(id)
        .reverse()
        .map((a) => this.byId.get(a)!),
      self,
    ];
  }

  depth(id: string): number {
    return this.byId.has(id) ? this.ancestors(id).length : -1;
  }

  isAncestor(a: string, b: string): boolean {
    if (a === b || !this.byId.has(b)) return false;
    for (let p = this.parentOf(b); p !== null; p = this.parentOf(p)) if (p === a) return true;
    return false;
  }

  height(id: string): number {
    if (!this.byId.has(id)) return -1;
    const base = this.depth(id);
    let most = 0;
    for (const d of this.descendants(id)) most = Math.max(most, this.depth(d) - base);
    return most;
  }

  nestError(id: string, parentId: string | null): NestError | null {
    if (!this.byId.has(id)) return 'missing';
    if (parentId === null) return null;
    if (parentId === id) return 'cycle';
    if (!this.byId.has(parentId)) return 'missing';
    if (this.isAncestor(id, parentId)) return 'cycle';
    if (this.depth(parentId) + 1 + this.height(id) > MAX_COLLECTION_DEPTH) return 'too_deep';
    return null;
  }

  canNest(id: string, parentId: string | null): boolean {
    return this.nestError(id, parentId) === null;
  }

  canHoldChild(parentId: string | null): boolean {
    if (parentId === null) return true;
    return this.byId.has(parentId) && this.depth(parentId) + 1 <= MAX_COLLECTION_DEPTH;
  }

  ordered(): TreeEntry[] {
    if (!this.orderCache) {
      this.orderCache = this.visible(new Set());
      this.orderCache.forEach((e, i) => this.rank.set(e.row.id, i));
    }
    return this.orderCache;
  }

  visible(collapsed: ReadonlySet<string>): TreeEntry[] {
    const out: TreeEntry[] = [];
    const walk = (p: string | null, depth: number) => {
      for (const row of this.children(p)) {
        const hasChildren = this.children(row.id).length > 0;
        out.push({ row, depth, hasChildren });
        if (hasChildren && !collapsed.has(row.id)) walk(row.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }

  homeIn(itemId: string, rootId: string): string | null {
    if (!this.byId.has(rootId)) return null;
    this.ordered();
    const rootDepth = this.depth(rootId);
    let best: string | null = null;
    let bestDepth = Infinity;
    for (const c of this.memberships.get(itemId) ?? []) {
      if (!this.byId.has(c) || (c !== rootId && !this.isAncestor(rootId, c))) continue;
      const d = this.depth(c) - rootDepth;
      if (d < bestDepth || (d === bestDepth && this.rank.get(c)! < this.rank.get(best!)!)) {
        best = c;
        bestDepth = d;
      }
    }
    return best;
  }
}

// What the grid area of a scope shows (WP-10.4, LIB-12): the shopping views, nothing while the
// library loads, the empty message, or the items; and whether the quick note leads it. All and
// Inbox keep the quick note when they are empty, so a new library can start with a note.
import type { Scope } from '@/core/scope';

const QUICK_NOTE_SCOPES = new Set<Scope['kind']>(['all', 'inbox']);

export interface Body {
  kind: 'auctions' | 'plan' | 'loading' | 'empty' | 'items';
  quickNote: boolean;
}

export function libraryBody({
  scope,
  ready,
  count,
  searching,
  saved,
}: {
  scope: Scope;
  ready: boolean;
  count: number;
  /** Chips or typed text narrow the scope. */
  searching: boolean;
  /** A saved search is open. */
  saved: boolean;
}): Body {
  if (scope.kind === 'auctions' || scope.kind === 'plan')
    return { kind: scope.kind, quickNote: false };
  if (!ready) return { kind: 'loading', quickNote: false };
  return {
    kind: count ? 'items' : 'empty',
    quickNote: QUICK_NOTE_SCOPES.has(scope.kind) && !searching && !saved,
  };
}

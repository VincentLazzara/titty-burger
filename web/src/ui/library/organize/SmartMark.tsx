// A card the rule brought in (the design review, SR 32): on a smart space's page, an item shown
// only because the rule matches it, not one added by hand, says "Auto" in its corner row. The
// page's tiles (page/items/Tile.tsx) and the library cards of "Everything else" (Card.tsx) both
// wear it; outside a smart space's page it never shows. A space whose every item came from the
// rule marks none: its Smart pill already says so, and a badge on every card tells nothing.
import type { Row } from '@saver/extension/sync/merge';
import type { LibraryIndex } from '@/core/scope';
import { Sparkle } from 'lucide-react';
import { useContext } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { PageContext } from '@/ui/page/context';

const handSpaces = new WeakMap<LibraryIndex, Set<string>>();

/** The collections with at least one item added by hand (live memberships), once per index. */
function withHandAdded(index: LibraryIndex): Set<string> {
  let set = handSpaces.get(index);
  if (!set) {
    set = new Set();
    for (const ids of index.memberships?.values() ?? []) for (const id of ids) set.add(id);
    handSpaces.set(index, set);
  }
  return set;
}

/**
 * Whether the smart space whose page this is shows the item only because its rule matches it,
 * beside items added by hand.
 */
export function useRuleOnly(item: Row): boolean {
  const { library } = useApp();
  const page = useContext(PageContext);
  const id = page?.collectionId;
  const index = library?.index;
  if (!id || !index?.matches?.get(id)?.has(item.id)) return false;
  if (index.memberships?.get(item.id)?.has(id)) return false;
  return withHandAdded(index).has(id);
}

/** "Auto", in a card's corner row, when the rule brought the item in. */
export function AutoMark({ item }: { item: Row }) {
  if (!useRuleOnly(item)) return null;
  return (
    <span data-mark="auto" className="smart-auto-mark shrink-0">
      <Sparkle aria-hidden />
      <span aria-hidden>{t('smart.auto')}</span>
      <span className="sr-only">{t('smart.autoLabel')}</span>
    </span>
  );
}

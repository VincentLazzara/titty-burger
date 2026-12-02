// A page opened at one of its lines (audit AU-7): a search hit on a collection page asks for its
// block before it goes to the page; the page, once drawn, shows the block's tab, scrolls the line
// into view and marks it for a moment ([data-search-hit], home.css). A request left unanswered
// for a few seconds (the page never opened) is dropped.
//
// Or at its cards (round 2, AU-8): the capture toast's Open (one item) or Show (several) asks for
// what was just saved to the page, and so does a paste or drop on the page. The cards may be on a
// tab not shown (on the user's Organization page the note was on no tab shown, under Overview):
// the page shows the tab its cards are on, scrolls to the first card and marks each.
//
// Round 2 review: the tab to show can be the page body ("Overview", id null): the cards are under
// the first tab once the Cards tab is removed, and a line can be in the body. So "no switch" is
// undefined, never null. And while the item is open over the page (Open shows it there), the mark
// waits: its moment starts when the overlay closes.
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { cardsShownOn, type TabLayout } from '@/core/page/tabs';
import { parseRoute, useRoute } from '@/ui/route';

export type RevealRequest =
  | { collectionId: string; blockId: string; tabId: string | null }
  | { collectionId: string; itemIds: string[] };

/**
 * The tab to show for a request; undefined when the tab shown will do (or the bar has no such
 * tab). null is the page body, "Overview". A line is on its block's tab; the cards are on their
 * own tab, under the first tab (which may be the body), or on every tab.
 */
export function tabToShow(
  want: RevealRequest,
  layout: TabLayout | null,
  shown: string | null,
): string | null | undefined {
  if (!layout?.tabbed) return undefined;
  let tab: string | null;
  if ('itemIds' in want) {
    if (cardsShownOn(layout, shown)) return undefined;
    tab = layout.place === 'first' ? (layout.order[0]?.id ?? null) : layout.cardsTab;
  } else tab = want.tabId;
  if (tab === shown) return undefined;
  return layout.order.some((e) => e.id === tab) ? tab : undefined;
}

const WAIT_MS = 6000;
const MARK_MS = 2400;
let pending: (RevealRequest & { until: number }) | null = null;
// A page already shown hears a request too (the capture toast's Open on the page it is on):
// nothing on the page changes, so the request is what the page watches.
let asked = 0;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const askedNow = () => asked;

export function requestReveal(r: RevealRequest, now = Date.now()): void {
  pending = { ...r, until: now + WAIT_MS };
  asked += 1;
  for (const fn of [...listeners]) fn();
}

/** The request for this page, if one is waiting (with when it stops waiting). */
export function revealFor(
  collectionId: string,
  now = Date.now(),
): (RevealRequest & { until: number }) | null {
  if (!pending || pending.until < now) return (pending = null);
  return pending.collectionId === collectionId ? pending : null;
}

const unmarkLater = (els: HTMLElement[]) =>
  setTimeout(() => els.forEach((el) => el.removeAttribute('data-search-hit')), MARK_MS);

/**
 * An item is open over the page. The address says so first: the toast's Open sets it and asks for
 * the card in one go, and the page can find the card before the route hears of the item.
 */
const itemOpen = () => parseRoute(location.hash).item != null;

/** Answers a waiting request on this page: its tab first, then the line or the cards. */
export function useRevealLine(
  collectionId: string,
  activeTabId: string | null,
  setActiveTabId: (id: string | null) => void,
  root: RefObject<HTMLElement | null>,
  /** Changes when the page is drawn again (its blocks arrived). */
  drawn: unknown,
  /** The page's tabs (CollectionPage's ctl.tabs); null for a page without them. */
  layout: TabLayout | null = null,
): void {
  const ask = useSyncExternalStore(subscribe, askedNow, askedNow);
  // An item open over the page (the toast's Open): the mark waits for it to close, which is a
  // change of route.
  const [route] = useRoute();
  const waiting = useRef<HTMLElement[] | null>(null);
  useEffect(() => {
    if (!waiting.current || itemOpen()) return;
    const els = waiting.current;
    waiting.current = null;
    els[0].scrollIntoView({ block: 'nearest' });
    unmarkLater(els);
  }, [route]);

  useEffect(() => {
    const want = revealFor(collectionId);
    if (!want) return;
    const tab = tabToShow(want, layout, activeTabId);
    if (tab !== undefined) {
      setActiveTabId(tab);
      return;
    }
    const selector =
      'itemIds' in want
        ? want.itemIds.map((id) => `[data-item="${CSS.escape(id)}"]`).join(',')
        : `[data-block="${CSS.escape(want.blockId)}"]`;
    if (!selector) return void (pending = null);
    // Each frame while the request waits: a card just saved is drawn once the library has it,
    // and nothing else on the page changes then (review: a paste on a busy machine came after
    // 120 frames, and the page had stopped looking).
    let raf = 0;
    const find = () => {
      const els = [...(root.current?.querySelectorAll<HTMLElement>(selector) ?? [])];
      if (!els.length) {
        if (Date.now() <= want.until) raf = requestAnimationFrame(find);
        return;
      }
      pending = null;
      els[0].scrollIntoView({ block: 'center' });
      for (const el of els) el.setAttribute('data-search-hit', '');
      if (itemOpen()) waiting.current = els;
      else unmarkLater(els);
    };
    find();
    return () => cancelAnimationFrame(raf);
  }, [collectionId, activeTabId, setActiveTabId, root, drawn, layout, ask]);
}

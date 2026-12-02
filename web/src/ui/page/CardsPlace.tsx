// Where a page with tabs shows its cards (core/page/tabs.ts; the user, 2026-11-29: "they should not
// be in todo. Or overview. We should be able to have them in their own tab"): a menu on the cards
// themselves, wherever they are, beside their layout and size. In a tab of their own (the
// default), on every tab (the way it was: "frozen"), or under the first tab only. The cards keep
// the user's eye: once moved, the page shows the tab they went to, and the focus comes back to
// this button there.
import { ChevronDown, PanelTop } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { CardsPlace } from '@/core/page/style';
import { CARDS_TAB, placeCards } from '@/core/page/tabs';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { usePage } from './context';
import { tabTitle } from './TabsBar';

/** How long the menu drawn where the cards went may wait to take the focus. */
const REFOCUS_MS = 2000;
/** Collections whose cards just moved, until when the menu drawn with them takes the focus. */
const wantsFocus = new Map<string, number>();

export function CardsPlaceMenu() {
  const { tabs, run, whenPage, setActiveTabId, collectionId } = usePage();
  // A choice moves the cards (and this button) away: the closing menu (which may close after the
  // move, at the end of its exit) leaves the focus to `choose`.
  const moving = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  // The menu drawn where the cards landed (it may mount a render or two after the move) takes the
  // focus once; a header has it twice, in its toolbar and beside its folded one, and draws one.
  useEffect(() => {
    const until = wantsFocus.get(collectionId);
    if (until === undefined) return;
    if (Date.now() > until) wantsFocus.delete(collectionId);
    else if (button.current?.offsetParent) {
      wantsFocus.delete(collectionId);
      button.current.focus();
    }
  });
  if (!tabs.tabbed) return null;
  // The first tab besides the cards' own: where "under the first tab" puts them.
  const first = tabs.order.find((e) => !e.cards);
  const firstName = !first
    ? ''
    : first.id === null
      ? t('page.tabs.main')
      : tabTitle(first.block, tabs);
  const short = {
    tab: t('page.cards.shortTab'),
    every: t('page.cards.shortEvery'),
    first: t('page.cards.shortFirst', { name: firstName }),
  } satisfies Record<CardsPlace, string>;
  const label = t('page.cards.place');
  const choose = async (place: CardsPlace) => {
    if (place === tabs.place) return;
    moving.current = true;
    wantsFocus.set(collectionId, Date.now() + REFOCUS_MS);
    const ok = await run(async (ed) => {
      await ed.transaction((tx) => placeCards(tx, tabs, place));
      return true;
    });
    const landed = ok && (await whenPage((p) => p.style.cardsPlace === place, 1500));
    // The page follows the cards to their tab; the menu drawn there takes the focus as it mounts.
    if (landed && place === 'tab') return setActiveTabId(CARDS_TAB);
    if (landed && place === 'first' && first) return setActiveTabId(first.id);
    // Still drawn here (on every tab, they stayed): no render may come to take it.
    requestAnimationFrame(() => {
      if (!wantsFocus.has(collectionId)) return;
      const drawn = [
        ...document.querySelectorAll<HTMLElement>(
          `[data-cards-place="${CSS.escape(collectionId)}"]`,
        ),
      ].find((el) => el.offsetParent !== null);
      if (!drawn) return;
      wantsFocus.delete(collectionId);
      drawn.focus();
    });
  };
  return (
    <Menu>
      <Tip label={label}>
        <MenuTrigger asChild>
          <button
            ref={button}
            type="button"
            className={cn('page-look-button', pressable)}
            aria-label={t('page.cards.placeButton', { place: short[tabs.place], options: label })}
            data-cards-place={collectionId}
          >
            <PanelTop className="size-[15px]" aria-hidden />
            <span className="truncate">{short[tabs.place]}</span>
            <ChevronDown className="size-3.5 opacity-60" aria-hidden />
          </button>
        </MenuTrigger>
      </Tip>
      <MenuContent
        align="end"
        collisionPadding={8}
        aria-label={label}
        // `choose` puts the focus back on this button on the tab the cards went to.
        onCloseAutoFocus={(e) => {
          if (!moving.current) return;
          moving.current = false;
          e.preventDefault();
        }}
      >
        <MenuRadioGroup value={tabs.place} onValueChange={(v) => void choose(v as CardsPlace)}>
          <MenuRadioItem value="tab">{t('page.cards.placeTab')}</MenuRadioItem>
          <MenuRadioItem value="every">{t('page.cards.placeEvery')}</MenuRadioItem>
          <MenuRadioItem value="first">
            {t('page.cards.placeFirst', { name: firstName })}
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

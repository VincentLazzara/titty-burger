// The Display bar (WP-10.23, contract C12; 07 §4.4, F12 addendum): a small frosted pill centred
// at the foot of the grid pane with two buttons, Sort (a menu: Newest first, Recently updated,
// Random and "Shuffle again") and Layout (⌘L, the Layout panel rising above the pill). The button
// whose menu or panel is open is a filled accent circle. Esc or a click outside closes either and
// gives the focus back to its button.
import { Check, LayoutGrid, ListFilter } from 'lucide-react';
import { Popover as P } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/messages/t';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import { DisplayPanel } from './DisplayPanel';
import { SORTS, useDisplay, type Layout } from './settings';
import { shuffleAgain } from './shuffle';
import '@/styles/layout.css';

const mac = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function DisplayBar({
  viewKey,
  onShuffle = shuffleAgain,
  sorts = true,
  layouts,
  dates = true,
}: {
  viewKey: string | null;
  /** Deals the Random sort again (the view's own seed, when it keeps one). */
  onShuffle?: () => void;
  /** The view has a Sort; Auctions keeps its priority order (WP-10.37). */
  sorts?: boolean;
  /** The layouts the view offers; all when not given. */
  layouts?: readonly Layout[];
  /** The view has date stamps. */
  dates?: boolean;
}) {
  const controls = useDisplay(viewKey);
  const { display, set } = controls;
  const [open, setOpen] = useState<'sort' | 'layout' | null>(null);
  const layoutButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // ⌘L (Ctrl+L) opens and closes the Layout panel from anywhere in the library.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'l' || e.shiftKey || e.altKey) return;
      if (!(mac() ? e.metaKey : e.ctrlKey)) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[role="dialog"]:not([data-display-panel-root])')) return;
      e.preventDefault();
      setOpen((o) => (o === 'layout' ? null : 'layout'));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const shortcut = mac() ? t('display.keyMac') : t('display.keyOther');
  return (
    <div className="display-dock" data-display-bar="">
      <P.Root open={open === 'layout'} onOpenChange={(o) => setOpen(o ? 'layout' : null)}>
        <P.Anchor asChild>
          <div role="toolbar" aria-label={t('display.bar')} className="display-pill">
            {sorts && (
              <Menu open={open === 'sort'} onOpenChange={(o) => setOpen(o ? 'sort' : null)}>
                <Tip label={t('display.sort')} side="top">
                  <MenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('display.sort')}
                      data-open={open === 'sort' ? '' : undefined}
                      className="display-pill-button press-in"
                    >
                      <ListFilter className="size-4" aria-hidden strokeWidth={2} />
                    </button>
                  </MenuTrigger>
                </Tip>
                <MenuContent side="top" align="center" sideOffset={10} className="display-menu">
                  {SORTS.map((sort) => (
                    <MenuItem
                      key={sort}
                      data-sort={sort}
                      onSelect={() => set({ sort })}
                      className="pr-8"
                    >
                      {t(`display.sortBy.${sort}`)}
                      {display.sort === sort && (
                        <Check className="absolute right-2.5 text-accent!" aria-hidden />
                      )}
                    </MenuItem>
                  ))}
                  {display.sort === 'random' && (
                    <>
                      <MenuSeparator />
                      <MenuItem onSelect={onShuffle}>{t('display.shuffle')}</MenuItem>
                    </>
                  )}
                </MenuContent>
              </Menu>
            )}
            <Tip
              label={
                <span className="flex items-center gap-2">
                  {t('display.layout')}
                  <kbd className="display-kbd">{shortcut}</kbd>
                </span>
              }
              side="top"
            >
              <button
                ref={layoutButton}
                type="button"
                aria-label={t('display.layout')}
                aria-haspopup="dialog"
                aria-expanded={open === 'layout'}
                aria-keyshortcuts={mac() ? 'Meta+L' : 'Control+L'}
                data-open={open === 'layout' ? '' : undefined}
                className="display-pill-button press-in"
                onClick={() => setOpen((o) => (o === 'layout' ? null : 'layout'))}
              >
                <LayoutGrid className="size-4" aria-hidden strokeWidth={2} />
              </button>
            </Tip>
          </div>
        </P.Anchor>
        <P.Portal>
          <P.Content
            ref={panel}
            side="top"
            align="center"
            sideOffset={12}
            collisionPadding={12}
            aria-label={t('display.panel')}
            data-display-panel-root=""
            className="display-panel"
            onOpenAutoFocus={(e) => {
              // The chosen tile takes the focus, so the arrow keys work at once.
              e.preventDefault();
              requestAnimationFrame(() =>
                panel.current
                  ?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
                  ?.focus(),
              );
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              layoutButton.current?.focus();
            }}
            onInteractOutside={(e) => {
              // A press on the Layout button toggles it; it must not close and reopen it.
              if (layoutButton.current?.contains(e.target as Node)) e.preventDefault();
            }}
          >
            <DisplayPanel
              viewKey={viewKey}
              controls={controls}
              onShuffle={onShuffle}
              sorts={sorts}
              layouts={layouts}
              dates={dates}
            />
          </P.Content>
        </P.Portal>
      </P.Root>
    </div>
  );
}

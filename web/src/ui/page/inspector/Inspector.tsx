// The inspector of a collection page (WP-10.15, ADR-0013 §3; Craft's right rail): Insert, Format,
// Style and Info. A 320 px rail that slides in from the right on a wide window, a sheet that
// rises from the bottom on a phone. Escape from anywhere on the page (not one that closes a
// popover, menu or dialog first) or the close button puts it away (audit #28); the focus moves
// into the panel when it opens and back to what opened it when it closes. It is a drop zone of
// nothing, so a preset dragged back over it inserts nowhere.
import { useDroppable } from '@dnd-kit/core';
import { X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { DUR_FAST, DUR_SLOW, EASE_OUT, easeOut } from '@/ui/kit/motion';
import { pressable } from '@/ui/kit/pressable';
import { Segmented } from '@/ui/kit/segmented';
import { INSPECTOR_TABS, usePage, type InspectorTab } from '../context';
import { dndId } from '../dnd/state';
import { FormatPanel } from './FormatPanel';
import { InfoPanel } from './InfoPanel';
import { InsertPanel } from './InsertPanel';
import { StylePanel } from './StylePanel';

export const INSPECTOR_WIDTH = 320;

/** True on a phone-width window. */
export function usePhone(): boolean {
  const query = '(max-width: 767px)';
  const [phone, setPhone] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

/** Layers that take Escape before the inspector: popovers, menus, dialogs, listboxes. */
const LAYERS =
  '[role="dialog"]:not([data-inspector]), [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper] > [data-state="open"]';

function layerOpen(): boolean {
  if (document.querySelector(LAYERS)) return true;
  try {
    return document.querySelector(':modal') !== null;
  } catch {
    return false;
  }
}

/**
 * Escape closes the open inspector from anywhere on the page, unless a popover, menu or dialog is
 * open (it closes first). The focus moves into `panel` on open and back to the element that had
 * it (the header button, by default the one that shows the open tab) on close.
 */
export function useInspectorKeys(
  open: boolean,
  close: () => void,
  panel: RefObject<HTMLElement | null>,
): void {
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    // The element that had the focus; after a click that left it on the page (a Mac does not
    // focus a clicked button), the header button that shows the open tab.
    trigger.current =
      active instanceof HTMLElement && active !== document.body && !panel.current?.contains(active)
        ? active
        : document.querySelector<HTMLElement>('[data-inspector-opener][aria-pressed="true"]');
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? el;
    first?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (layerOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const back = trigger.current;
      trigger.current = null;
      // Back to the trigger, unless the focus has gone somewhere else on purpose.
      const now = document.activeElement;
      const lost = !now || now === document.body || !!panel.current?.contains(now);
      if (back?.isConnected && lost) back.focus({ preventScroll: true });
    };
  }, [open, close, panel]);
}

const PANELS: Record<InspectorTab, () => React.ReactNode> = {
  insert: InsertPanel,
  format: FormatPanel,
  style: StylePanel,
  info: InfoPanel,
};

export function Inspector() {
  const { inspector } = usePage();
  const phone = usePhone();
  const reduce = useReducedMotion();
  const { setNodeRef } = useDroppable({ id: dndId.inspector, data: { type: 'inspector' } });
  const Panel = PANELS[inspector.tab];
  const panel = useRef<HTMLElement | null>(null);
  const { setOpen } = inspector;
  const close = useCallback(() => setOpen(false), [setOpen]);
  useInspectorKeys(inspector.open, close, panel);
  // Quiet (the user, 2026-11-13: the open was "too long too flashy"): on a desktop the rail fades
  // in from a few pixels over --dur, no spring; a phone's sheet still rises from the bottom.
  const hidden = phone ? { y: '100%' } : { x: 12 };
  const enter = phone ? { duration: DUR_SLOW, ease: EASE_OUT } : easeOut;
  const leave = { duration: DUR_FAST, ease: EASE_OUT };
  return (
    <AnimatePresence>
      {inspector.open && (
        <motion.aside
          key="inspector"
          ref={(el) => {
            setNodeRef(el);
            panel.current = el;
          }}
          tabIndex={-1}
          role="complementary"
          aria-label={t('page.inspector.title')}
          data-inspector=""
          data-inspector-panel=""
          className={phone ? 'page-sheet' : 'page-rail'}
          initial={reduce ? { opacity: 0 } : { ...hidden, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: 1, transition: enter }}
          exit={reduce ? { opacity: 0 } : { ...hidden, opacity: 0, transition: leave }}
        >
          {phone && <span className="page-sheet-grip" aria-hidden />}
          <div className="flex items-center gap-2 px-4 pt-4 pb-3">
            <Segmented<InspectorTab>
              value={inspector.tab}
              onChange={inspector.setTab}
              label={t('page.inspector.title')}
              options={INSPECTOR_TABS.map((tab) => ({
                value: tab,
                label: t(`page.inspector.${tab}`),
              }))}
              className="min-w-0 flex-1 [&>button]:flex-1 [&>button]:px-1.5"
            />
            <button
              type="button"
              onClick={() => inspector.setOpen(false)}
              aria-label={t('close')}
              className={cn(
                pressable,
                'grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-ink/6 hover:text-ink',
              )}
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <motion.div
              key={inspector.tab}
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: DUR_FAST, ease: EASE_OUT }}
            >
              <Panel />
            </motion.div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

// Capture from the sidebar (the user, 2026-11-13: "instead of having that new note on EVERY single
// page, just add a text box inside the side menu. and if collapsed a plus button that opens up"):
// - SideCapture: the expanded sidebar's field, under the search; it saves to the collection shown
//   (its placeholder names it), else to the library;
// - CaptureButton: a + that opens the same field in a popover, for the folded rail and the phone's
//   top bar. N, or text pasted outside a field, opens it when no field is shown.
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import type { Route } from '@/ui/route';
import {
  CAPTURE_OPEN_EVENT,
  CAPTURE_TEXT_EVENT,
  CaptureBar,
  type CaptureTextDetail,
} from './CaptureBar';

/** The collection the shown place saves to, and its name. */
export function useCaptureTarget(route: Route): { id: string | null; name: string | null } {
  const { library } = useApp();
  const id = route.scope.kind === 'collection' ? route.scope.id : null;
  const row = id ? library.index.collectionById.get(id) : undefined;
  return { id, name: typeof row?.name === 'string' && row.name ? row.name : null };
}

function placeholderFor(name: string | null): string {
  return name ? t('capture.placeholderIn', { name }) : t('capture.placeholderSide');
}

export function SideCapture({ route }: { route: Route }) {
  const target = useCaptureTarget(route);
  return (
    <CaptureBar
      key={target.id ?? 'library'}
      collectionId={target.id}
      variant="side"
      placeholder={placeholderFor(target.name)}
    />
  );
}

export function CaptureButton({
  route,
  side = 'right',
  className,
}: {
  route: Route;
  side?: 'right' | 'bottom';
  className?: string;
}) {
  const target = useCaptureTarget(route);
  const [open, setOpen] = useState(false);
  const pending = useRef<CaptureTextDetail | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  // N, or text pasted outside a field, opens the popover when no other field takes it.
  useEffect(() => {
    // Only a + that shows takes N or a paste, and only when no capture field is there to take it.
    const takes = () =>
      Boolean(button.current?.getClientRects().length) &&
      !document.querySelector('[data-capture-bar]');
    const onOpen = (e: Event) => {
      if (e.defaultPrevented || !takes()) return;
      e.preventDefault();
      setOpen(true);
    };
    const onText = (e: Event) => {
      const detail = (e as CustomEvent<CaptureTextDetail>).detail;
      if (open || e.defaultPrevented || !detail || detail.collectionId !== target.id) return;
      if (!takes()) return;
      e.preventDefault();
      pending.current = detail;
      setOpen(true);
    };
    window.addEventListener(CAPTURE_OPEN_EVENT, onOpen);
    window.addEventListener(CAPTURE_TEXT_EVENT, onText);
    return () => {
      window.removeEventListener(CAPTURE_OPEN_EVENT, onOpen);
      window.removeEventListener(CAPTURE_TEXT_EVENT, onText);
    };
  }, [open, target.id]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={t('capture.newNote')} side={side}>
        <PopoverTrigger asChild>
          <button
            ref={button}
            type="button"
            aria-label={t('capture.newNote')}
            className={className ?? 'sb-rail-btn pressable'}
            data-on={open || undefined}
            data-capture-button=""
          >
            <Plus className="size-[17px]" aria-hidden />
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        side={side}
        align="start"
        collisionPadding={12}
        className="w-[min(320px,calc(100vw-24px))] p-2"
        aria-label={t('capture.newNote')}
      >
        <PopoverCapture
          collectionId={target.id}
          placeholder={placeholderFor(target.name)}
          pending={pending}
          onSaved={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The popover's field; text that opened it is handed to it once it listens. */
function PopoverCapture({
  collectionId,
  placeholder,
  pending,
  onSaved,
}: {
  collectionId: string | null;
  placeholder: string;
  pending: React.MutableRefObject<CaptureTextDetail | null>;
  onSaved(): void;
}) {
  useEffect(() => {
    const detail = pending.current;
    pending.current = null;
    if (detail)
      window.dispatchEvent(new CustomEvent(CAPTURE_TEXT_EVENT, { detail, cancelable: true }));
  }, [pending]);
  return (
    <CaptureBar
      collectionId={collectionId}
      variant="side"
      placeholder={placeholder}
      autoFocus
      onSaved={onSaved}
    />
  );
}

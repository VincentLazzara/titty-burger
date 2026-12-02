// The saved date on a long hover (R-21, F6): after 2000 ms of continuous hover under a fine
// pointer, a light caption types in at the card's top left ("Saved 3 days ago"), one character
// each 18 ms (`--dur-type`); leaving slides it up 4 px and fades it in 120 ms. With reduced motion
// it fades in and out whole. Touch screens never show it: their hover is a tap.
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { savedLabel } from '@/ui/library/format';

export const SAVED_DATE = { delayMs: 2000, charMs: 18, outMs: 120 } as const;

const query = (q: string) =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(q).matches
    : false;

/** A pointer that hovers: a mouse or a trackpad, never a finger. */
export const finePointer = () => query('(hover: hover) and (pointer: fine)');
export const reducedMotion = () => query('(prefers-reduced-motion: reduce)');

interface Shown {
  label: string;
  chars: number;
  out: boolean;
  fade: boolean;
}

/**
 * The caption's state and the hover handlers that drive it. `savedMs` is when the item was saved;
 * null shows nothing.
 */
export function useSavedDate(savedMs: number | null) {
  const [shown, setShown] = useState<Shown | null>(null);
  const timers = useRef<number[]>([]);
  const clear = () => {
    for (const id of timers.current.splice(0)) {
      window.clearTimeout(id);
      window.clearInterval(id);
    }
  };
  useEffect(() => clear, []);

  const onMouseEnter = useCallback(() => {
    clear();
    if (savedMs == null || !finePointer()) return;
    timers.current.push(
      window.setTimeout(() => {
        const label = savedLabel(savedMs, Date.now());
        if (reducedMotion()) {
          setShown({ label, chars: label.length, out: false, fade: true });
          return;
        }
        setShown({ label, chars: 1, out: false, fade: false });
        const tick = window.setInterval(() => {
          setShown((s) => {
            if (!s || s.out) return s;
            if (s.chars >= s.label.length) {
              window.clearInterval(tick);
              return s;
            }
            return { ...s, chars: s.chars + 1 };
          });
        }, SAVED_DATE.charMs);
        timers.current.push(tick);
      }, SAVED_DATE.delayMs),
    );
  }, [savedMs]);

  const onMouseLeave = useCallback(() => {
    clear();
    setShown((s) => (s ? { ...s, out: true } : s));
    timers.current.push(window.setTimeout(() => setShown(null), SAVED_DATE.outMs));
  }, []);

  return { shown, onMouseEnter, onMouseLeave };
}

/** The caption itself, in the card's corner row after its marks. */
export function SavedDateCaption({ shown }: { shown: Shown | null }) {
  if (!shown) return null;
  return (
    <span
      data-saved-date={shown.out ? 'out' : 'in'}
      data-motion={shown.fade ? 'fade' : 'type'}
      aria-label={shown.label}
      className={cn(
        'saved-date min-w-0 truncate rounded-full px-2 text-[11px] leading-5 font-medium',
      )}
    >
      <span data-typed="" aria-hidden>
        {shown.label.slice(0, shown.chars)}
      </span>
    </span>
  );
}

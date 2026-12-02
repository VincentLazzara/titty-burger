// The most the user will bid on a lot (SHOP-12), in its own column of the Priority view (audit #45).
// Saved on Enter or when the field loses focus. Escape puts the saved value back: the blur it causes
// must not save the draft it just dropped.
import type { Row } from '@saver/extension/sync/merge';
import { useRef, useState } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { usePlanEditor } from '@/ui/content/TierPicker';
import { act } from '@/ui/library/organize/errors';

export function MaxBid({ entry, item }: { entry: Row; item: Row }) {
  const { library, notify } = useApp();
  const plan = usePlanEditor();
  const currency =
    (entry.currency as string | null) ??
    (library.auctions.get(item.id)?.currency as string | null) ??
    'USD';
  const saved = entry.max_bid != null ? String(Number(entry.max_bid)) : '';
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    if (draft === null) return;
    const text = draft.replace(/[^0-9.]/g, '');
    const value = text ? Number(text) : null;
    setDraft(null);
    if (value !== null && !Number.isFinite(value)) return;
    if ((value === null ? '' : String(value)) === saved) return;
    void act(notify, () => plan.setMaxBid(item.id, value, value === null ? null : currency));
  };
  return (
    <span className="group/max relative flex h-7 items-center rounded-lg bg-ink/[0.04] transition-colors duration-(--auc-dur-fast) focus-within:bg-surface focus-within:shadow-[0_0_0_1.5px_color-mix(in_srgb,var(--accent)_55%,transparent)] hover:bg-ink/[0.07]">
      <span aria-hidden className="pointer-events-none pl-2 text-[12px] text-muted">
        {currency === 'USD' ? '$' : currency}
      </span>
      <input
        inputMode="decimal"
        value={draft ?? saved}
        placeholder={t('plan.maxBidNone')}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            // Escape here cancels the edit only; the overlay or page keeps its own Escape.
            e.stopPropagation();
            cancelled.current = true;
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
        aria-label={t('plan.maxBidFor', { title: (item.title as string) ?? '' })}
        className="h-full w-full min-w-0 bg-transparent pr-2 pl-1 text-right text-[12.5px] text-ink tabular-nums outline-none placeholder:text-muted/80"
      />
    </span>
  );
}

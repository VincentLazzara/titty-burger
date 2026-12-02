// The priority tier of an item (SHOP-12): S, A, B, C, as one labelled segmented control (audit #44)
// with the chosen tier filled in its color. A click on the current tier takes the item off the
// list. Writes go through PlanEditor (core/plan.ts), so the Mac and iPhone see them.
import type { Row } from '@saver/extension/sync/merge';
import { useMemo } from 'react';
import { PlanEditor, planEntryId, TIERS, type Tier } from '@/core/plan';
import { useLive } from '@/data/live';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Tip } from '@/ui/kit/popover';
import { act } from '@/ui/library/organize/errors';
import '@/styles/auctions.css';

/** Tier colors, light enough for dark ink: gold, green, blue, gray. */
export const TIER_COLOR: Record<Tier, string> = {
  S: 'bg-[#f4c542] text-[#2b2100]',
  A: 'bg-[#7fd18b] text-[#0d2a12]',
  B: 'bg-[#8cb8f2] text-[#0b2140]',
  C: 'bg-[#c9c9c9] text-[#222]',
};

/** The same colors as values, for dots. */
export const TIER_HEX: Record<Tier, string> = {
  S: '#f4c542',
  A: '#7fd18b',
  B: '#8cb8f2',
  C: '#c9c9c9',
};

export function usePlanEditor(): PlanEditor {
  const { account } = useApp();
  return useMemo(() => new PlanEditor(account), [account]);
}

/** The plan entry of an item, live. */
export function usePlanEntry(itemId: string): Row | null {
  const { account } = useApp();
  return useLive(
    () => account.store.row('plan_entries', planEntryId(itemId)),
    [account, itemId],
    null as Row | null,
  );
}

export function TierPicker({
  itemId,
  tier,
  size = 'sm',
  onSet,
}: {
  itemId: string;
  tier: Tier | null;
  size?: 'sm' | 'md';
  /** Writes the tier instead of the default (the end of the tier). */
  onSet?: (tier: Tier | null) => Promise<void>;
}) {
  const { notify } = useApp();
  const plan = usePlanEditor();
  return (
    <div role="group" aria-label={t('plan.priority')} data-size={size} className="tier-picker">
      {TIERS.map((x) => {
        const on = tier === x;
        const label = on ? t('plan.clearTier') : t('plan.setTier', { tier: x });
        return (
          <Tip key={x} label={label}>
            <button
              type="button"
              aria-pressed={on}
              aria-label={label}
              onClick={(e) => {
                e.stopPropagation();
                const next = on ? null : x;
                void act(notify, () => (onSet ? onSet(next) : plan.setTier(itemId, next)));
              }}
              className={cn('tier-chip pressable', on && TIER_COLOR[x])}
            >
              {x}
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

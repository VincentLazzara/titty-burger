// One saved lot (R-35, audit #42 to #47): the same row in All lots and Priority, on fixed columns
// so nothing moves when a lot is ranked: the plate, the title with its house and lot number, the
// bid in whole dollars, the countdown and the tier control (Priority adds the max bid before the
// countdown). The row answers the pointer (fill, press, a chevron) and opens the lot; its controls
// keep their own clicks. An ended lot says "Final bid" and offers no tiers.
import type { Row } from '@saver/extension/sync/merge';
import { ChevronDown, ChevronRight, ChevronUp, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import type { Tier } from '@/core/plan';
import { isStale, type Urgency } from '@/core/urgency';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { TierPicker } from '@/ui/content/TierPicker';
import { Tip } from '@/ui/kit/popover';
import { formatPrice } from '@/ui/library/format';
import { HouseBadge } from '@/ui/library/HouseBadge';
import { houseOf } from '@/ui/library/house';
import { AssetImage, cardAsset } from '@/ui/library/media';
import { useUi } from '@/ui/library/ui-state';
import { Countdown } from './Countdown';
import { clockTime } from './format';
import { lotOf } from './lots';
import { MaxBid } from './MaxBid';
import { useUrgency } from './useTick';
import { easeLayout } from '@/ui/kit/motion';

export type AuctionsMode = 'all' | 'priority';

/** Moves within a tier (Priority); a missing direction is disabled. */
export interface LotMoves {
  up?: () => void;
  down?: () => void;
}

const ROW_MOTION = easeLayout;

/** Clicks on these keep to themselves; anywhere else on the row opens the lot. */
const OWN_CLICK = 'button, input, a, label, [data-own-click]';

export function LotRow({
  item,
  view = 'all',
  tier = null,
  entry = null,
  moves,
  onSetTier,
}: {
  item: Row;
  view?: AuctionsMode;
  tier?: Tier | null;
  /** The lot's plan entry (Priority shows its max bid). */
  entry?: Row | null;
  moves?: LotMoves;
  onSetTier?: (tier: Tier | null) => Promise<void>;
}) {
  const { library } = useApp();
  const ui = useUi();
  const auction = library.auctions.get(item.id);
  const lot = lotOf(item, library, Date.now());
  const v = lot.values;
  const house = houseOf(item, auction);
  const live = useUrgency(lot.endsAt);
  const level: Urgency = lot.over ? 'ended' : live;
  const now = Date.now();
  const stale = !lot.over && lot.endsAt !== null && isStale(lot.asOf, now);
  const title = (item.title as string) || t('card.untitled');
  const price = v?.amount != null ? formatPrice(v.amount, v.currency, { whole: true }) : null;
  const kind = v?.kind
    ? lot.over && v.kind === 'bid'
      ? t('auctions.finalBid')
      : t(`listing.kind.${v.kind}`)
    : null;
  const lotNumber = auction?.lot_number != null ? String(auction.lot_number) : null;
  const open = () => ui.openItem(item.id);

  return (
    <motion.li
      layout="position"
      layoutId={`lot-${item.id}`}
      transition={ROW_MOTION}
      data-lot={item.id}
      data-view={view}
      data-urgency={level}
      data-over={lot.over || undefined}
      className="lot-row"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest(OWN_CLICK)) return;
        open();
      }}
    >
      <span data-col="thumb" className="lot-thumb lot-press">
        <AssetImage
          asset={cardAsset(item, library.assets.get(item.id), library.products.get(item.id))}
          alt=""
          fit="contain"
          className="size-full"
        />
      </span>
      <div data-col="title" className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" onClick={open} className="lot-title lot-press min-w-0">
            <span className="truncate">{title}</span>
            <ChevronRight className="lot-chevron size-3.5" aria-hidden />
          </button>
          {entry?.set_by === 'assistant' && <AssistantMark />}
          {moves && <Moves moves={moves} />}
        </div>
        <div className="lot-meta">
          {house && <HouseBadge house={house} />}
          {lotNumber && (
            <>
              {house && (
                <span className="lot-sep" aria-hidden>
                  ·
                </span>
              )}
              <span className="shrink-0">{t('auctions.lotNumber', { lot: lotNumber })}</span>
            </>
          )}
          {stale && (
            <>
              {(house || lotNumber) && (
                <span className="lot-sep" aria-hidden>
                  ·
                </span>
              )}
              <span className="truncate">
                {t('urgency.asOf', { when: clockTime(lot.asOf as number, now) })}
              </span>
            </>
          )}
        </div>
      </div>
      <div data-col="price" className="lot-price">
        <span className="lot-price-amount">{price ?? t('auctions.noBid')}</span>
        {kind && price && <span className="lot-price-kind">{kind}</span>}
      </div>
      {view === 'priority' && (
        <div data-col="max" data-set={entry?.max_bid != null || undefined} className="min-w-0">
          {entry && !lot.over && <MaxBid entry={entry} item={item} />}
        </div>
      )}
      <div data-col="ends" className="min-w-0">
        {lot.over ? <EndedChip /> : <Countdown endsAt={lot.endsAt} asOf={lot.asOf} />}
      </div>
      <div data-col="tiers" className="lot-tiers">
        {!lot.over && <TierPicker itemId={item.id} tier={tier} onSet={onSetTier} />}
      </div>
    </motion.li>
  );
}

/** A lot that closed (its status says so, or its end passed). */
function EndedChip() {
  return (
    <span className="countdown" data-urgency="ended">
      <span className="countdown-dot" aria-hidden />
      {t('urgency.ended')}
    </span>
  );
}

function Moves({ moves }: { moves: LotMoves }) {
  const button = (label: string, run: (() => void) | undefined, icon: ReactNode) => (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        disabled={!run}
        onClick={run}
        className="lot-move pressable grid size-6 place-items-center rounded-md text-muted transition-colors duration-(--auc-dur-fast) hover:bg-ink/7 hover:text-ink active:scale-90 disabled:pointer-events-none disabled:opacity-30"
      >
        {icon}
      </button>
    </Tip>
  );
  return (
    <span className="lot-moves">
      {button(t('plan.moveUp'), moves.up, <ChevronUp className="size-4" aria-hidden />)}
      {button(t('plan.moveDown'), moves.down, <ChevronDown className="size-4" aria-hidden />)}
    </span>
  );
}

export function AssistantMark() {
  return (
    <Tip label={t('plan.assistantHint')}>
      <span
        data-own-click=""
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-md bg-mark/12 px-1.5 py-0.5 text-[11px] font-medium',
        )}
      >
        <Sparkles className="size-3" aria-hidden />
        {t('plan.assistant')}
      </span>
    </Tip>
  );
}

// The ticket face of an auction lot (collections, 07 §4.5): the plate, a perforated tear line, then
// the lot number, house, title and current bid beside a stub with the countdown. After
// opensourceui.in's cinema-ticket-card and event-countdown-card (MIT, © 2026 Bidyut Kundu).
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { houseOf } from '@/ui/library/house';
import { CatalogPrice, catalogPrice, Plate } from './Catalog';
import { TICKET, type FaceLayout } from './layout';
import { useLot } from './LotChip';
import { NoteSnippet } from './NoteSnippet';

/** A ticket: the plate, a perforated tear line, then the lot's words beside its stub. */
export function TicketFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const T = TICKET;
  const lot = useLot(item);
  const { library } = useApp();
  const house = houseOf(item, library.auctions.get(item.id));
  const number = lot.auction?.lot_number as string | null | undefined;
  const mono = [number ? t('face.lot', { n: number }) : null, house?.name ?? null]
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      data-face-body="ticket"
      data-urgency={lot.level}
      className="face-ticket flex size-full flex-col"
    >
      <div
        className="catalog-plate relative shrink-0 overflow-hidden"
        style={{ margin: `${T.inset}px ${T.inset}px 0`, height: layout.pic }}
      >
        <Plate item={item} />
      </div>
      <div aria-hidden className="face-perf shrink-0" style={{ height: T.perf }} />
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 px-[14px] text-left" style={{ paddingTop: T.top }}>
          <div
            className="face-ticket-mono truncate font-mono text-[9px] leading-[14px] tracking-[0.2em] uppercase"
            style={{ height: T.mono }}
          >
            {mono || t('type.auction')}
          </div>
          <div
            className="text-[14px] leading-[19px] font-semibold tracking-[-0.005em] break-words"
            style={{
              marginTop: T.gap,
              height: layout.titleLines * T.title,
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: layout.titleLines,
              overflow: 'hidden',
            }}
          >
            {layout.title}
          </div>
          <div className="flex items-center" style={{ marginTop: T.bidGap, height: T.bid }}>
            <CatalogPrice price={catalogPrice(lot.values)} className="text-[13px] leading-[18px]" />
          </div>
          {layout.snippet && <NoteSnippet snippet={layout.snippet} style={{ marginTop: T.gap }} />}
        </div>
        <div
          className="face-stub flex shrink-0 flex-col items-center justify-center gap-2"
          style={{ width: T.stub }}
        >
          <span
            data-countdown={lot.level}
            className="face-stub-text font-mono text-[10px] font-semibold tracking-[0.14em] uppercase tabular-nums"
            style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
          >
            {lot.old && '~'}
            {lot.text}
          </span>
        </div>
      </div>
    </div>
  );
}

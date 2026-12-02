// The pinned strip on Home (LIB-12, R-09): the same pins in the same order on every device, as
// 96 px tiles with their titles under them, in a strip that scrolls sideways. It shows on Home
// only, between the collections and the feed bar, and hides under a filter or a search. Drag a
// tile to reorder; the order is `items.pin_key` (WP-9.1). Tiles lift under the pointer and show
// their unpin control (WP-10.13). A tile lifts its wrapper, which casts the shadow; the rounded
// clip inside it paints the ground and holds still, its picture too (V1c, V1e; round 3: the clip
// lifted itself over its own ground, the hairline recipe).
import type { Row } from '@saver/extension/sync/merge';
import { Pin, PinOff } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { typeLabel } from '@/ui/faces/layout';
import { Tip } from '@/ui/kit/popover';
import { EdgeScroller } from '@/ui/layout/EdgeScroller';
import { cardKind } from './Card';
import { itemUrls, setActiveDrag, writePayload } from './drag/payload';
import { excerpt } from './format';
import { AssetImage, cardAsset } from './media';
import { personTitle } from '../../core/text';

/**
 * A collection page's pinned items (WP-10.37: pins live in collections, not in the feed). The
 * order is the account's one pin order, so a move here is placed among all pins.
 */
export function PinnedStrip({
  onOpen,
  collectionId,
}: {
  onOpen(id: string): void;
  collectionId: string;
}) {
  const { library, organize, notify } = useApp();
  const all = library.index.pinned();
  const pins = all.filter((p) => library.index.inCollection(p.id, collectionId));
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  if (!pins.length) return null;

  const drop = async (index: number) => {
    const id = dragging;
    setDragging(null);
    setOver(null);
    if (!id) return;
    const from = pins.findIndex((p) => p.id === id);
    const to = from >= 0 && from < index ? index - 1 : index;
    if (to === from) return;
    // The place among all pins: before the shown pin it lands on, else after the last shown one.
    // Named by id, so the model finds it in its own order: an index into this filtered strip,
    // translated through the library's list, assumed both lists alike (audit P8).
    const rest = pins.filter((p) => p.id !== id);
    const before = rest[to];
    const last = rest[rest.length - 1];
    if (before) await organize.movePinBeside(id, { before: before.id });
    else if (last) await organize.movePinBeside(id, { after: last.id });
  };

  return (
    <section aria-label={t('pins.label')} className="home-pins" data-pins>
      <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-ink/80">
        <Pin className="size-3.5 text-mark" aria-hidden />
        {t('pins.label')}
      </h2>
      <EdgeScroller label={t('pins.label')} gap={12} trackClassName="home-pins-track">
        {pins.map((item, i) => (
          <div
            key={item.id}
            draggable
            onDragStart={(e) => {
              setDragging(item.id);
              // The library's card payload (R-28), so a sidebar row or a Home card takes the pin
              // too (2026-11-29); the strip itself reorders from `dragging`, not from the data.
              writePayload(e.dataTransfer, [item.id], itemUrls([item]));
              setActiveDrag({ ids: [item.id] });
            }}
            onDragEnd={() => (setDragging(null), setOver(null), setActiveDrag(null))}
            onDragOver={(e) => {
              e.preventDefault();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setOver(e.clientX < r.left + r.width / 2 ? i : i + 1);
            }}
            onDrop={(e) => {
              e.preventDefault();
              void drop(over ?? i);
            }}
            className={cn(
              'group relative shrink-0',
              over === i &&
                'before:absolute before:inset-y-1 before:-left-1.5 before:w-0.5 before:rounded before:bg-mark',
              over === i + 1 &&
                i === pins.length - 1 &&
                'after:absolute after:inset-y-1 after:-right-1.5 after:w-0.5 after:rounded after:bg-mark',
              dragging === item.id && 'opacity-40',
            )}
          >
            <button
              type="button"
              onClick={() => onOpen(item.id)}
              className="home-pin pressable"
              aria-label={pinName(item)}
            >
              <span className="card-lift card-host block size-[96px] rounded-xl shadow-(--card-shadow)">
                <span
                  data-pin-frame=""
                  className="block size-full overflow-hidden rounded-[inherit] bg-surface"
                >
                  <PinTile item={item} assets={library.assets.get(item.id)} />
                </span>
              </span>
              <span className="home-pin-name">{pinName(item)}</span>
            </button>
            <Tip label={t('pins.unpin')}>
              <button
                type="button"
                onClick={async () => {
                  await organize.unpin([item.id]);
                  notify(t('pins.unpinned'));
                }}
                aria-label={t('pins.unpin')}
                className="pressable absolute -top-1.5 right-[-6px] grid size-6 scale-75 place-items-center rounded-full bg-surface text-muted opacity-0 shadow-md transition-[opacity,transform,color] duration-(--dur) ease-(--ease-spring) group-focus-within:scale-100 group-focus-within:opacity-100 group-hover:scale-100 group-hover:opacity-100 hover:text-ink [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100"
              >
                <PinOff className="size-3" />
              </button>
            </Tip>
          </div>
        ))}
      </EdgeScroller>
    </section>
  );
}

function pinName(item: Row): string {
  return (
    personTitle(item.title) ||
    personTitle(item.source_title) ||
    excerpt(item.body_md, 60) ||
    // Never the raw key of a type the catalog does not name (G1).
    typeLabel(item.type, 'card.untitled')
  );
}

function PinTile({ item, assets }: { item: Row; assets: Row[] | undefined }) {
  const asset = cardAsset(item, assets);
  if (asset && cardKind(item) !== 'paper')
    return (
      <AssetImage
        asset={asset}
        fit={asset.role === 'screenshot' ? 'top' : 'cover'}
        alt={personTitle(item.title) ?? ''}
        className="size-full"
        imgClassName="card-img"
      />
    );
  return (
    <div className="flex size-full flex-col p-2.5">
      <span className="font-display line-clamp-3 text-[12.5px] leading-snug">
        {excerpt(item.body_md ?? item.title, 90) || t('card.untitled')}
      </span>
    </div>
  );
}

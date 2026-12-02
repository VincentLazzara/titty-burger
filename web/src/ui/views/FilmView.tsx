// The film layout (WP-10.7, WP-10.23): the library as rolls of film, one per collection or per
// month (the Display panel's "Group by"), on the opensourceui.in FilmStripCard. Each roll scrolls
// sideways in an EdgeScroller (audit #20). A frame is an item; double-click opens it. A product or
// lot is its catalog face (WP-10.19); a saved page without a picture is a tinted panel of its
// words.
import type { Row } from '@saver/extension/sync/merge';
import { useMemo, useState } from 'react';
import { interval } from '@/core/calendar';
import { createdMs } from '@/core/scope';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { typeLabel } from '@/ui/faces/layout';
import { CatalogFace, cardKind, wordsTint } from '@/ui/library/Card';
import { excerpt, host, siteName } from '@/ui/library/format';
import type { ViewProps } from '@/ui/library/Masonry';
import { AssetImage, cardAsset, isWebsite, previewAsset } from '@/ui/library/media';
import { FilmStripCard } from './film-strip-card';
import { personTitle } from '../../core/text';

const ROLL_LIMIT = 80;
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

interface Roll {
  key: string;
  label: string;
  items: Row[];
}

export function FilmView({
  items,
  selection,
  onPointer,
  onOpen,
  onActivate,
  cardWidth,
  nav,
  collectionId,
}: ViewProps & { collectionId: string | null }) {
  const { library, prefs, calendar } = useApp();
  const group = collectionId ? 'month' : prefs.rollGroup;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const frameWidth = Math.round(cardWidth * 0.55);

  const rolls: Roll[] = useMemo(() => {
    const out = new Map<string, Roll>();
    const add = (key: string, label: string, item: Row) => {
      let roll = out.get(key);
      if (!roll) out.set(key, (roll = { key, label, items: [] }));
      roll.items.push(item);
    };
    for (const item of items) {
      if (group === 'collection') {
        const member = library.index.collections.find((c) =>
          library.index.memberships.get(item.id)?.has(c.id),
        );
        if (member)
          add(member.id, prefs.collections[member.id]?.roll || (member.name as string), item);
        else add('none', t('film.noCollection'), item);
      } else {
        const start = interval(calendar, 'month', createdMs(item)).start;
        add(String(start), monthFmt.format(start), item);
      }
    }
    return [...out.values()];
  }, [items, group, library.index, prefs.collections, calendar]);

  const position = useMemo(() => new Map(items.map((i, n) => [i.id, n])), [items]);
  nav.current = (from, dir) =>
    Math.min(Math.max(from + (dir === 'left' || dir === 'up' ? -1 : 1), 0), items.length - 1);

  return (
    <div data-view="film" className="space-y-7" role="listbox" aria-multiselectable>
      {rolls.map((roll, n) => {
        const all = expanded.has(roll.key);
        const shown = all ? roll.items : roll.items.slice(0, ROLL_LIMIT);
        return (
          <FilmStripCard
            key={roll.key}
            label={t('film.roll', { n: n + 1, name: roll.label, count: roll.items.length })}
            frameWidth={frameWidth}
            frames={shown.map((item) => ({
              key: item.id,
              label:
                personTitle(item.title) ||
                excerpt(item.body_md, 60) ||
                host(item) ||
                typeLabel(item.type),
              selected: selection.has(item.id),
              onPointer: (e) => onPointer(e, item),
              onOpen: () => onOpen(item),
              onActivate: (e) => onActivate?.(e, item),
              drag: { item, selection },
              content: <FrameContent item={item} assets={library.assets.get(item.id)} />,
            }))}
            footer={
              shown.length < roll.items.length ? (
                <button
                  type="button"
                  onClick={() => setExpanded(new Set([...expanded, roll.key]))}
                  className="press-in shrink-0 border-2 border-neutral-800 px-3 text-[10px] tracking-wide text-neutral-300 transition-[color,border-color,transform] duration-(--dur,200ms) hover:border-neutral-600 hover:text-white focus-visible:outline-2 focus-visible:outline-neutral-400"
                  style={{ height: Math.round(frameWidth * 1.25) }}
                >
                  {t('film.more', { count: roll.items.length - shown.length })}
                </button>
              ) : undefined
            }
            data-position={position.get(roll.items[0]?.id)}
          />
        );
      })}
    </div>
  );
}

export function FrameContent({ item, assets }: { item: Row; assets: Row[] | undefined }) {
  const kind = cardKind(item);
  if (kind === 'listing')
    return (
      <div className="catalog-frame relative size-full">
        <div className="catalog-plate absolute inset-0 rounded-none!">
          <CatalogFace item={item} compact />
        </div>
      </div>
    );
  if (isWebsite(item) && !previewAsset(item, assets)) {
    const description =
      typeof item.source_description === 'string' ? item.source_description.trim() : '';
    return (
      <div
        data-panel="text"
        className="flex size-full flex-col gap-1 p-2 font-sans"
        style={{ background: wordsTint(item) }}
      >
        <span className="truncate text-[9px] leading-tight text-ink/60">
          {siteName(item) ?? host(item) ?? typeLabel(item.type)}
        </span>
        <span className="line-clamp-4 text-[11px] leading-tight font-semibold break-words text-ink">
          {personTitle(item.title) || personTitle(item.source_title) || t('card.untitled')}
        </span>
        {description && (
          <span className="line-clamp-3 text-[9.5px] leading-snug break-words text-ink/65">
            {description}
          </span>
        )}
      </div>
    );
  }
  const asset = cardAsset(item, assets);
  if (asset && kind !== 'paper')
    return (
      <AssetImage
        asset={asset}
        alt=""
        fit={asset.role === 'screenshot' ? 'top' : 'cover'}
        className="size-full"
        imgClassName="card-img"
      />
    );
  return (
    <div className="size-full bg-[#f4efe2] p-1.5 font-sans text-[10px] leading-snug text-[#222]">
      <span className="line-clamp-[8]">{excerpt(item.body_md ?? item.title, 160)}</span>
    </div>
  );
}

// The small tag on a card naming the collection it lives in (ADR-0018 §5; batch 3 B4). On a
// collection page it shows on a featured link and on a section item from deeper down: the item's
// home under the page ("Bathroom"). Elsewhere (Home's feed, the library views) it names the
// item's collections: the first in tree order, then "+N" for the others. Clicking it opens that
// collection's page; it never selects or opens the card.
import type { Row } from '@saver/extension/sync/merge';
import { useContext, type SyntheticEvent } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { PageContext } from '../context';
import { useNest } from '../nest_context';

const keep = (e: SyntheticEvent) => e.stopPropagation();

export function HomeTag({ ids, link = false }: { ids: string[]; link?: boolean }) {
  const { library } = useApp();
  const first = ids.length ? library.index.collectionById?.get(ids[0]) : undefined;
  if (!first) return null;
  const name = first.name as string;
  const more = ids.length - 1;
  return (
    <a
      href={`#/c/${encodeURIComponent(first.id)}`}
      className="home-tag pressable"
      data-home-tag={first.id}
      data-link={link ? '' : undefined}
      aria-label={t('card.homeTag', { name })}
      onMouseDown={keep}
      onPointerDown={keep}
      onClick={keep}
      onDoubleClick={keep}
    >
      <span className="home-tag-name">{name}</span>
      {more > 0 && (
        <span className="home-tag-more">{t('card.moreCollections', { count: more })}</span>
      )}
    </a>
  );
}

/** The ids of the live collections the item is a direct member of, in tree order. */
export function memberCollections(item: Row, index: ReturnType<typeof useApp>['library']['index']) {
  const mine = index.memberships?.get(item.id);
  if (!mine?.size) return [];
  return index.collections.filter((c) => mine.has(c.id)).map((c) => c.id);
}

/** The tag a card shows where it is: its home under a page, else its collections. */
export function CardTag({ item }: { item: Row }) {
  const page = useContext(PageContext);
  const nest = useNest();
  const { library } = useApp();
  if (page) {
    const home = nest.homes.get(item.id);
    return home ? <HomeTag ids={[home]} link={nest.links.has(item.id)} /> : null;
  }
  return <HomeTag ids={memberCollections(item, library.index)} />;
}

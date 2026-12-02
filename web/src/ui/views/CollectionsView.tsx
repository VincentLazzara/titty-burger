// Every collection at once (WP-10.9, WP-10.21): each one a small pile of its prints in the
// collection's look (audit #59): the cover on top, else the theme's surface, the prints behind it
// tinted by the theme, its accent dot, name (in its title style, 2026-11-21) and count (own and
// subcollections' items, once; R-12) under it. A pile opens its collection and takes dragged items (R-28). WP-10.62: or the
// collections as a stack of folders (FolderStack, auto colors), a choice kept in this browser:
// the top-level ones as folders, each one's subcollections as chips inside it (the tree stays).
import type { Row } from '@saver/extension/sync/merge';
import { motion } from 'motion/react';
import { useMemo, type CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { useCollectionDrop } from '@/ui/home/drop';
import { FolderStack } from '@/ui/home/FolderStack';
import { Segmented } from '@/ui/kit/segmented';
import { useScheme } from '@/ui/look/scheme';
import { tokenColor } from '@/ui/page/style/tokens';
import { COLLECTIONS_LOOKS } from '@/prefs/prefs';
import { Print } from '@/ui/home/Print';
import { useShellLook } from '@/ui/home/useShellLook';
import { StyledTitle } from '@/ui/page/TitleDisplay';
import { collectionMembers } from '@/ui/library/counts';
import { collectionCover } from '@/ui/library/cover';
import { cardAsset, AssetImage } from '@/ui/library/media';
import { NewCollectionButton } from '@/ui/library/organize/SidebarMenus';
import { easeLayout } from '@/ui/kit/motion';
import { parentName } from '@/ui/library/tree_indent';

interface Pile {
  collection: Row;
  parent: string | null;
  count: number;
  prints: Row[];
  cover: Row | null;
}

export function CollectionsView() {
  const { library, prefs, setPrefs, calendar } = useApp();
  const scheme = useScheme();
  const { index, assets } = library;
  const members = useMemo(() => collectionMembers(index, calendar), [index, calendar]);
  const piles: Pile[] = useMemo(() => {
    return index.collections.map((c) => {
      const items = members.get(c.id) ?? [];
      const style = prefs.collections[c.id];
      return {
        collection: c,
        parent: parentName(index, c.id),
        count: items.length,
        prints: items.slice(0, 3),
        cover: collectionCover(index, assets, c.id, style?.cover),
      };
    });
  }, [index, assets, prefs.collections, members]);
  const entries = useMemo(
    () =>
      index.hierarchy.children(null).map((c: Row) => ({
        collection: c,
        items: members.get(c.id) ?? [],
        kids: index.hierarchy
          .children(c.id)
          .map((k: Row) => ({ collection: k, count: members.get(k.id)?.length ?? 0 })),
      })),
    [index, members],
  );
  const folders = prefs.collectionsLook === 'folders';

  return (
    <section aria-label={t('piles.title')}>
      <header className="flex flex-wrap items-end justify-between gap-3 pt-2 pb-8">
        <h1 className="font-display text-[34px] leading-none tracking-[-0.015em] italic md:text-[44px]">
          {t('piles.title')}
        </h1>
        <div className="flex items-center gap-3">
          {piles.length > 0 && (
            <Segmented
              size="sm"
              label={t('piles.look')}
              className={cn('folders-switch', scheme === 'dark' && 'is-dark')}
              value={prefs.collectionsLook}
              onChange={(collectionsLook) => setPrefs((p) => ({ ...p, collectionsLook }))}
              options={COLLECTIONS_LOOKS.map((v) => ({ value: v, label: t(`piles.look.${v}`) }))}
            />
          )}
          <NewCollectionButton pill />
        </div>
      </header>
      {!library.ready ? null : piles.length === 0 ? (
        <p className="font-display py-24 text-center text-[20px] text-muted italic">
          {t('piles.empty')}
        </p>
      ) : folders ? (
        <FolderStack
          entries={entries}
          dark={scheme === 'dark'}
          accent={prefs.accent ?? tokenColor('--accent', '#ec5b2a')}
          label={t('piles.title')}
        />
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-8 gap-y-10">
          {piles.map((pile, i) => (
            <motion.li
              key={pile.collection.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                ...easeLayout,
                delay: Math.min(i, 12) * 0.035,
              }}
            >
              <PileLink pile={pile} assets={assets} />
            </motion.li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PileLink({ pile, assets }: { pile: Pile; assets: Map<string, Row[]> }) {
  const name = pile.collection.name as string;
  const look = useShellLook(pile.collection.id, name);
  const drop = useCollectionDrop(pile.collection.id);
  return (
    <a
      href={`#/c/${encodeURIComponent(pile.collection.id)}`}
      className="pile pressable group block rounded-xl outline-offset-4"
      {...drop.props}
      style={
        {
          ...drop.props.style,
          '--pile-accent': look.accent,
        } as CSSProperties
      }
      data-pile={pile.collection.id}
    >
      <PileArt pile={pile} assets={assets} wash={look.washCss} />
      <div className="mt-4 flex items-center justify-center gap-2 text-[13px]">
        <span aria-hidden className="pile-dot size-2.5 rounded-full" />
        <StyledTitle
          collectionId={pile.collection.id}
          name={name}
          className="truncate text-ink/85 group-hover:text-ink"
        />
        <span className="text-muted tabular-nums">{pile.count}</span>
      </div>
      {pile.parent && (
        <div className="mt-0.5 truncate text-center text-[11.5px] text-muted">
          {t('piles.inside', { name: pile.parent })}
        </div>
      )}
    </a>
  );
}

// The prints under the cover spread a little under the pointer or keyboard focus (WP-10.13); with
// reduced motion they keep still.
export const TILTS = [
  '-translate-x-2 -rotate-[5deg] motion-safe:group-hover:-translate-x-4 motion-safe:group-hover:-rotate-[9deg] motion-safe:group-focus-visible:-translate-x-4 motion-safe:group-focus-visible:-rotate-[9deg]',
  'translate-x-2 rotate-[4deg] motion-safe:group-hover:translate-x-4 motion-safe:group-hover:rotate-[8deg] motion-safe:group-focus-visible:translate-x-4 motion-safe:group-focus-visible:rotate-[8deg]',
];
/** The cover rises under the pointer or keyboard focus; with reduced motion it keeps still. */
export const COVER_LIFT =
  'motion-safe:group-hover:-translate-y-1.5 motion-safe:group-focus-visible:-translate-y-1.5';

function PileArt({ pile, assets, wash }: { pile: Pile; assets: Map<string, Row[]>; wash: string }) {
  // The cover lies on top, else the theme's surface with the newest print mounted on it; the
  // next prints peek out under it, tinted by the theme.
  const top = pile.cover ? null : (pile.prints[0] ?? null);
  const behind = (
    pile.cover
      ? pile.prints.filter((p) => cardAsset(p, assets.get(p.id))?.id !== pile.cover!.id)
      : pile.prints.slice(1)
  ).slice(0, 2);
  return (
    <div className="relative mx-auto aspect-[4/3] w-[86%]">
      {behind.map((p, i) => (
        <div
          key={p.id}
          className={`pile-print absolute inset-0 overflow-hidden rounded-lg shadow-(--card-shadow) transition-transform duration-(--dur-slow) ease-(--ease-out) ${TILTS[i % TILTS.length]}`}
        >
          <Print item={p} assets={assets} />
        </div>
      ))}
      <div
        className={`pile-top absolute inset-0 overflow-hidden rounded-lg shadow-(--card-shadow-hover) transition-[transform,box-shadow] duration-(--dur-slow) ease-(--ease-out) ${COVER_LIFT}`}
      >
        {pile.cover ? (
          <AssetImage asset={pile.cover} alt="" className="size-full" />
        ) : (
          <div className="pile-surface size-full" style={{ background: wash }}>
            {top ? (
              <span className="pile-mount">
                <Print item={top} assets={assets} />
              </span>
            ) : (
              <span className="pile-empty grid size-full place-items-center text-[12px]">
                {t('piles.nothingYet')}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Home's collections strip (WP-10.21, R-50, 07 §4.2): a row of collection cards that scrolls
// sideways and snaps, each card in its collection's look, ending in an "All collections" card.
// A card with a cover is a magazine cover: the picture fills it, the name is its masthead in the
// collection's font, the count sits at the foot in mono. A card without one is the collection's
// theme surface with up to three member prints fanned at the right. Hover lifts the card, fans the
// prints and lets the theme move; a card takes dragged items (R-28). The name is in the
// collection's title style (2026-11-21, mockup G: face, weight, spacing, case, slant, colour or
// gradient, outline; made to read on the card).
// The strip shows top-level collections only and wraps into at most two rows, with no sideways
// scroll (user feedback 2026-11-17: "I shouldnt have to scroll horizontally. if theres too many
// cards it should use two rows of cards"). What doesn't fit is behind the All collections card.
import type { Row } from '@saver/extension/sync/merge';
import { ArrowRight, Plus } from 'lucide-react';
import { useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { collectionMembers } from '@/ui/library/counts';
import { collectionCover } from '@/ui/library/cover';
import { AssetImage } from '@/ui/library/media';
import { NewCollectionButton } from '@/ui/library/organize/SidebarMenus';
import { useSubDrop } from '@/ui/library/drag/subDrop';
import { useCollectionDrop } from './drop';
import { Print } from './Print';
import { CardSurface } from './CardSurface';
import { useShellLook } from './useShellLook';
import type { ShellLook } from './looks';
import { luminance } from '@/core/page/style';
import { washStops } from '@/ui/look/identity';
import { useLibraryGround } from '@/ui/look/scheme';
import { StyledTitle } from '@/ui/page/TitleDisplay';
import { parentName } from '@/ui/library/tree_indent';

/** What a cover card's masthead sits on: the picture under its dark scrim. */
const COVER_GROUND = '#1a1816';

/**
 * What a theme card's name sits on, for its title style's colours (2026-11-21, mockup G: checked
 * against the card behind it): its caption's strip (dark glass or a light placard); else, on an
 * opaque wash of its own (a color, gradient or pattern), the wash's stop nearest the name's ink
 * (the darkest of a light wash, the lightest of a dark one), so the name reads on all of it;
 * else a dark look's ground, else the library's surface under the tint.
 */
export function cardGround(look: ShellLook, library: string): string {
  if (look.caption === 'glass') return '#2a2a2c';
  if (look.caption === 'placard') return '#faf8f5';
  const stops = look.ground === 'own' && look.look ? washStops(look.look.style.backdrop) : [];
  if (stops.length) {
    const byLight = [...stops].sort((a, b) => luminance(a) - luminance(b));
    return look.dark ? byLight[byLight.length - 1] : byLight[0];
  }
  if (look.dark) return '#1e1e20';
  return library;
}

/** Card size and spacing (R-50): `width` is a card's least width; `narrow` under 600 px. */
export const CARD = { width: 232, narrow: 150, height: 176, gap: 14, rows: 2 } as const;

/** How many columns of cards fit in `width` px. */
export function stripColumns(width: number): number {
  const min = width < 600 ? CARD.narrow : CARD.width;
  return Math.max(1, Math.floor((width + CARD.gap) / (min + CARD.gap)));
}

/** The collections shown in `cols` columns of two rows; the last cell is All collections. */
export function stripFit<T>(collections: T[], cols: number): T[] {
  const cells = cols * CARD.rows;
  return collections.length < cells ? collections : collections.slice(0, cells - 1);
}

/**
 * The grid's column count, from its width. A callback ref: the grid mounts only once there is a
 * collection (a new library, or Home drawn before the library is read), and is measured then.
 */
function useColumns() {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [cols, setCols] = useState(4);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setCols(stripColumns(w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref, cols };
}

export function CollectionStrip() {
  const { library, calendar } = useApp();
  const { index } = library;
  const members = useMemo(() => collectionMembers(index, calendar), [index, calendar]);
  // Top-level collections only, in the sidebar's order; subcollections live on their parent's page.
  const collections = useMemo(
    () => index.collections.filter((c) => !parentName(index, c.id)),
    [index],
  );
  const { ref, cols } = useColumns();
  const shown = stripFit(collections, cols);
  return (
    <section className="home-strip" aria-labelledby="home-strip-title" data-home-strip>
      <div className="home-strip-head">
        <h2 id="home-strip-title" className="text-[13px] font-medium text-ink/80">
          {t('home.collections')}
        </h2>
        {collections.length > 0 && (
          <a href="#/collections" className="home-link pressable" data-all-collections-link>
            {t('piles.title')}
            <ArrowRight className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
      {collections.length === 0 ? (
        <div className="flex flex-wrap items-center gap-4">
          <NewCollectionCard />
          <p className="max-w-[340px] text-[13px] leading-relaxed text-muted">
            {t('home.noCollections')}
          </p>
        </div>
      ) : (
        <div
          ref={ref}
          className="home-strip-grid"
          style={{ '--strip-cols': cols } as CSSProperties}
          data-strip-cols={cols}
        >
          {shown.map((c) => (
            <CollectionCard
              key={c.id}
              collection={c}
              items={members.get(c.id) ?? []}
              parent={null}
            />
          ))}
          <AllCollectionsCard collections={index.collections} />
        </div>
      )}
    </section>
  );
}

export function CollectionCard({
  collection,
  items,
  parent,
}: {
  collection: Row;
  items: Row[];
  parent: string | null;
}) {
  const { library, prefs } = useApp();
  const name = collection.name as string;
  const look = useShellLook(collection.id, name);
  const ground = useLibraryGround();
  const drop = useCollectionDrop(collection.id);
  // On its parent's page, the page's dragged cards (dnd-kit) drop here too.
  const sub = useSubDrop(collection.id);
  const dropOver = drop.over || sub.over;
  const [hover, setHover] = useState(false);
  const cover = collectionCover(
    library.index,
    library.assets,
    collection.id,
    prefs.collections[collection.id]?.cover,
  );
  const prints = items.slice(0, 3);
  // A smart space (WP-10.55) says so after its count.
  const count = library.index.isSmart(collection.id) ? (
    <>
      {t('home.itemCount', { count: items.length })}
      <span data-smart-mark="">
        {' · '}
        {t('smart.mark')}
      </span>
    </>
  ) : (
    t('home.itemCount', { count: items.length })
  );
  return (
    <a
      ref={sub.ref}
      href={`#/c/${encodeURIComponent(collection.id)}`}
      className={cn('home-card pressable', cover ? 'is-cover' : 'is-theme', look.dark && 'is-dark')}
      {...drop.props}
      style={{ ...drop.props.style, '--card-accent': look.accent } as CSSProperties}
      data-drop-over={dropOver ? '' : undefined}
      {...(sub.over ? { 'data-drop-label': t('page.sub.moveInto', { name }) } : {})}
      data-collection-card={collection.id}
      data-caption={look.caption}
      data-ground={look.ground}
      aria-label={t('home.cardLabel', { name, count: items.length })}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
    >
      {cover ? (
        <>
          {/* A bento's big cover loads the picture itself, not the soft thumbnail. */}
          <AssetImage asset={cover} alt="" className="home-card-cover" sharp />
          <span className="home-card-scrim" aria-hidden />
          <StyledTitle
            collectionId={collection.id}
            name={name}
            className="home-card-mast"
            ground={COVER_GROUND}
            style={{ fontFamily: look.font ?? undefined }}
          />
          <span className="home-card-count">{count}</span>
        </>
      ) : (
        <>
          <CardSurface look={look} live={hover || dropOver} />
          <span className="home-card-prints" aria-hidden>
            {prints.map((p, i) => (
              <span key={p.id} className="home-card-print" data-i={i}>
                <Print item={p} assets={library.assets} />
              </span>
            ))}
          </span>
          <span className="home-card-foot">
            {parent && (
              <span className="home-card-parent">{t('piles.inside', { name: parent })}</span>
            )}
            <StyledTitle
              collectionId={collection.id}
              name={name}
              className="home-card-name"
              ground={cardGround(look, ground.color)}
              style={{ fontFamily: look.font ?? undefined }}
            />
            <span className="home-card-count">{count}</span>
          </span>
        </>
      )}
    </a>
  );
}

/** The strip's last card: every collection at once, three fanned cards in the first accents. */
function AllCollectionsCard({ collections }: { collections: Row[] }) {
  return (
    <a href="#/collections" className="home-card is-all pressable" data-all-collections-card>
      <span className="home-all-fan" aria-hidden>
        {collections.slice(0, 3).map((c, i) => (
          <FanCard key={c.id} collection={c} i={i} />
        ))}
      </span>
      <span className="home-card-foot">
        <span className="home-card-name">{t('piles.title')}</span>
        <span className="home-card-count">
          {t('home.collectionCount', { count: collections.length })}
        </span>
      </span>
    </a>
  );
}

function FanCard({ collection, i }: { collection: Row; i: number }) {
  const look = useShellLook(collection.id, collection.name as string);
  return (
    <span
      className="home-all-card"
      data-i={i}
      style={{ '--card-accent': look.accent, background: look.washCss } as CSSProperties}
    />
  );
}

/** With no collection yet: a dashed card that makes one. */
function NewCollectionCard() {
  return (
    <div className="home-card is-new">
      <NewCollectionButton
        trigger={
          <button type="button" className="home-new pressable" data-new-collection-card>
            <Plus className="size-5" aria-hidden />
            <span>{t('collections.new')}</span>
          </button>
        }
      />
    </div>
  );
}

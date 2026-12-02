// Collections as a stack of file folders (WP-10.62; the user, 2026-11-14, after a Framer
// component): each one a flat colored folder with a tab on its top-left edge, overlapping in rows
// like papers in a drawer, two to a row of unequal widths so the tabs stagger (one to a row in a
// narrow column). A folder shows its count on its tab, then the collection's name, large and
// lowercase (CSS only: the DOM keeps the real name), and, when it has subcollections (All
// collections keeps the tree), up to four of them as small chips, each a link, then "+N". The
// folder is one link that covers it (a click or a tap opens the collection; keyboard focus brings
// its row forward with a ring); the chips sit above that link. A folder and each of its chips take
// dragged items as the piles do (R-28: useCollectionDrop, the same highlight). Every folder reaches
// down to the stack's foot under the later rows (its reach a sibling on its slot, outside the
// folder that lifts, tilts and takes the pointer, and inert), so the gap between two folders of a
// row shows the folder behind, never the page, and pointing at it wakes nothing. The last row
// stands only a short foot below its words.
//
// Under the pointer or keyboard focus the other folders go grey, the folder rises a few px and
// its three newest pictures fan out from behind its front; `tilt` also turns it toward the
// pointer. With reduced motion only the color changes: no lift, fan or tilt. A touch screen has no
// hover: each folder shows a strip of its three newest pictures under its name instead, mounted
// as it nears the screen. The colors come from core/page/folders (auto: each collection's own
// cover or picture colors, spread so no two folders share a hue).
import type { Row } from '@saver/extension/sync/merge';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { compareCreated } from '@/core/instant';
import { autoColor, folderColors, hashHue, type FolderColor } from '@/core/page/folders';
import type { ChildrenHover, ChildrenPalette } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { AssetImage, hexColor } from '@/ui/library/media';
import { useReducedMotionPref } from '@/ui/look/scheme';
import { imageChoice, type ImageChoice } from '@/ui/page/style/images';
import { useCollectionDrop, type DropProps } from './drop';
import { useSubDrop } from '@/ui/library/drag/subDrop';
import { LooksContext } from './useShellLook';
import '@/styles/folders.css';

export interface FolderKid {
  collection: Row;
  /** Its items as its page shows them. */
  count: number;
}

export interface FolderEntry {
  collection: Row;
  /** The collection's items as its page shows them (its own and its subcollections'). */
  items: Row[];
  /** Its subcollections, drawn as chips inside the folder (All collections). */
  kids?: FolderKid[];
}

/** How many subcollection chips a folder shows before "+N". */
export const KID_CHIPS = 4;

/** Below this width the stack is one folder to a row (a phone, or a narrow page). */
export const SINGLE_BELOW = 560;
/** Each row's two widths, in %, repeating: the tabs never line up. */
const ROW_WIDTHS: [number, number][] = [
  [57, 43],
  [44, 56],
  [61, 39],
  [47, 53],
];
/** A fan of 1, 2 or 3 pictures: each one's turn (deg) and offset (% of its width). */
const FANS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [
    [-8, -24],
    [8, 24],
  ],
  3: [
    [-12, -42],
    [12, 42],
    [0, 0],
  ],
};
/** How many of a collection's newest pictures its auto color reads. */
const COLOR_SAMPLE = 8;

/** A collection's pictures, newest first: at most `limit`. */
export function newestPictures(
  items: readonly Row[],
  assets: Map<string, Row[]>,
  limit: number,
): ImageChoice[] {
  const out: ImageChoice[] = [];
  // Newest first, a picture just captured too (no created_at until the sync answers: its id's
  // time); uuid7 ids break a tie (one push saves its rows at one server time).
  const sorted = [...items].sort(
    (a, b) => compareCreated(b, a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  for (const item of sorted) {
    const choice = imageChoice(item, assets);
    if (choice) out.push(choice);
    if (out.length >= limit) break;
  }
  return out;
}

/** Whether the device has a pointer that hovers (no fan on touch screens). */
function canHover(): boolean {
  return typeof matchMedia !== 'function' || matchMedia('(hover: hover)').matches;
}

/** Whether the device cannot hover at all (a touch screen): the folders show picture strips. */
function useNoHover(): boolean {
  const query = '(hover: none)';
  const [none, setNone] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const on = () => setNone(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return none;
}

/** True once `ref` comes near the screen (at once without IntersectionObserver); `when` gates it. */
function useNear(ref: RefObject<HTMLElement | null>, when: boolean): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!when || near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // The margin counts from the library's main scroller, not the window: with the window as the
    // root, the scroller's clip comes first and the margin never applies (as media.tsx; round 2,
    // 2026-11-29, vitest:folder_near). Outside it, the window.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { root: el.closest('.main-scroll'), rootMargin: '900px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, when, near]);
  return near;
}

function useColumns(ref: RefObject<HTMLElement | null>): 1 | 2 {
  const [cols, setCols] = useState<1 | 2>(() =>
    typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches ? 1 : 2,
  );
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      if (w > 0) setCols(w < SINGLE_BELOW ? 1 : 2);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return cols;
}

interface Placed {
  entry: FolderEntry;
  color: FolderColor;
  pictures: ImageChoice[];
}

export function FolderStack({
  entries,
  palette = 'auto',
  hover = 'lift',
  dark,
  accent,
  label,
}: {
  entries: FolderEntry[];
  palette?: ChildrenPalette;
  hover?: ChildrenHover;
  /** Whether the ground under the stack is dark (the dark side of each scheme). */
  dark: boolean;
  /** The page's accent, for the mono scheme. */
  accent: string;
  label: string;
}) {
  const { library, prefs } = useApp();
  const looks = useContext(LooksContext);
  const reduce = useReducedMotionPref();
  const ref = useRef<HTMLDivElement>(null);
  const cols = useColumns(ref);
  const touch = useNoHover();
  const [active, setActive] = useState<string | null>(null);

  const placed: Placed[] = useMemo(() => {
    const { index, assets } = library;
    const sampled = entries.map((e) => newestPictures(e.items, assets, COLOR_SAMPLE));
    const sources = entries.map((e, i) => {
      const id = e.collection.id;
      const coverId = looks?.get(id)?.cover ?? prefs.collections[id]?.cover ?? null;
      const cover = coverId ? hexColor(index.byId.get(coverId)?.dominant_color) : null;
      return {
        id,
        color: autoColor(
          cover,
          sampled[i].map((p) => p.dominant),
        ),
      };
    });
    const colors = folderColors(sources, palette, { dark, accent });
    return entries.map((entry, i) => ({
      entry,
      color: colors[i],
      pictures: sampled[i].slice(0, 3),
    }));
  }, [entries, library, looks, prefs.collections, palette, dark, accent]);

  const rows: Placed[][] = [];
  for (let i = 0; i < placed.length; i += cols) rows.push(placed.slice(i, i + cols));
  const kids = entries.some((e) => (e.kids?.length ?? 0) > 0);
  const thumbs = touch && placed.some((p) => p.pictures.length > 0);

  return (
    <div
      ref={ref}
      role="list"
      aria-label={label}
      className={cn('folders', cols === 1 && 'is-single')}
      data-folders=""
      data-cols={cols}
      data-hover={hover}
      data-reduced={reduce ? '' : undefined}
      data-active={active ? '' : undefined}
      data-kids={kids ? '' : undefined}
      data-thumbs={thumbs ? '' : undefined}
      style={{ '--front': rows.length + 1 } as CSSProperties}
    >
      {rows.map((row, r) => (
        <div
          key={r}
          role="none"
          className="folders-row"
          // --below: how many rows lie in front, so each folder reaches the stack's foot.
          style={{ zIndex: r + 1, '--below': rows.length - 1 - r } as CSSProperties}
        >
          {row.map((p, k) => (
            <Folder
              key={p.entry.collection.id}
              placed={p}
              width={cols === 1 ? 100 : row.length === 1 ? 100 : ROW_WIDTHS[r % 4][k]}
              active={active === p.entry.collection.id}
              motion={!reduce}
              tilt={hover === 'tilt' && !reduce}
              touch={touch}
              onActive={(on) =>
                setActive((a) =>
                  on ? p.entry.collection.id : a === p.entry.collection.id ? null : a,
                )
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function Folder({
  placed,
  width,
  active,
  motion,
  tilt,
  touch,
  onActive,
}: {
  placed: Placed;
  width: number;
  active: boolean;
  motion: boolean;
  tilt: boolean;
  touch: boolean;
  onActive(on: boolean): void;
}) {
  const { library } = useApp();
  const { entry, color, pictures } = placed;
  const id = entry.collection.id;
  const name = entry.collection.name as string;
  const count = entry.items.length;
  const kids = entry.kids ?? [];
  const shown = kids.slice(0, KID_CHIPS);
  const more = kids.length - shown.length;
  // Straight, flush edges; only the tabs vary a little in length, so they stagger.
  const seed = hashHue(id);
  const vars = {
    '--fill': color.fill,
    '--folder-ink': color.ink,
    '--folder-soft': color.soft,
    '--tab-w': `${36 + Math.round(seed * 8)}%`,
  } as CSSProperties;
  const fan = FANS[pictures.length] ?? [];
  // The fan mounts on the folder's first hover or keyboard focus, never up front: a stack of 40
  // would otherwise fetch 120 pictures, and touch never shows them. On touch the strip mounts as
  // the folder nears the screen.
  const [primed, setPrimed] = useState(false);
  const prime = () => {
    if (!primed && canHover()) setPrimed(true);
  };
  const self = useRef<HTMLDivElement>(null);
  const near = useNear(self, touch && pictures.length > 0);
  const drop = useCollectionDrop(id);
  // On the parent's page, the page's dragged cards (dnd-kit) drop here too.
  const sub = useSubDrop(id);

  const enter = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    prime();
    onActive(true);
  };
  const leave = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    onActive(false);
    e.currentTarget.style.removeProperty('--rx');
    e.currentTarget.style.removeProperty('--ry');
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!tilt || e.pointerType === 'touch') return;
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    e.currentTarget.style.setProperty('--ry', `${(x * 14).toFixed(2)}deg`);
    e.currentTarget.style.setProperty('--rx', `${(-y * 10).toFixed(2)}deg`);
    e.currentTarget.style.setProperty('--mx', `${Math.round((x + 0.5) * 100)}%`);
    e.currentTarget.style.setProperty('--my', `${Math.round((y + 0.5) * 100)}%`);
  };
  const focus = (e: FocusEvent<HTMLDivElement>) => {
    let visible = true;
    try {
      visible = (e.target as Element).matches(':focus-visible');
    } catch {
      // An engine without :focus-visible: treat every focus as the keyboard's.
    }
    if (!visible) return;
    prime();
    onActive(true);
  };

  return (
    <div
      role="listitem"
      className="folder-slot"
      style={{ flexBasis: `calc(${width}% - ${width === 100 ? 0 : 5}px)` }}
    >
      {/* The reach to the stack's foot: beside the folder, so it neither lifts, tilts nor wakes it. */}
      <span
        className="folder-under"
        aria-hidden
        style={{ '--fill': color.fill } as CSSProperties}
      />
      <div
        ref={(el) => {
          self.current = el;
          sub.ref(el);
        }}
        className={cn('folder', active && 'is-active', tilt && 'is-tilt')}
        {...drop.props}
        data-drop-over={drop.over || sub.over ? '' : undefined}
        {...(sub.over ? { 'data-drop-label': t('page.sub.moveInto', { name }) } : {})}
        style={{ ...drop.props.style, ...vars }}
        data-folder={id}
        data-active={active ? '' : undefined}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onPointerMove={move}
        onFocus={focus}
        onBlur={() => onActive(false)}
      >
        {motion && primed && fan.length > 0 && (
          <span className="folder-fan" aria-hidden data-fan={pictures.length}>
            {pictures.map((p, i) => (
              <span
                key={p.item.id}
                className="folder-pic"
                data-folder-pic={p.item.id}
                style={
                  {
                    '--r': `${fan[i][0]}deg`,
                    '--x': `${fan[i][1]}%`,
                    '--delay': `${i * 45}ms`,
                  } as CSSProperties
                }
              >
                <AssetImage
                  asset={p.thumb}
                  alt=""
                  tint={p.dominant}
                  className="size-full rounded-[3px]"
                />
              </span>
            ))}
          </span>
        )}
        <span className="folder-shape" aria-hidden>
          <span className="folder-tab">
            <svg className="folder-tab-slant" viewBox="0 0 40 32" preserveAspectRatio="none">
              <path d="M0 0H8C10.4 0 11.7 1 12.8 3.4L21.6 26.6C22.7 29.6 24.3 32 27.5 32H40V34H0Z" />
            </svg>
          </span>
          <span className="folder-body" />
          {tilt && <span className="folder-gloss" />}
        </span>
        {/* The folder's link covers it; what it shows is drawn above, out of the pointer's way. */}
        <a
          href={`#/c/${encodeURIComponent(id)}`}
          className="folder-link"
          aria-label={t('home.cardLabel', { name, count })}
        />
        <span className="folder-count tabular-nums" aria-hidden>
          <span className="folder-count-text">
            {t('home.itemCount', { count })}
            {library.index.isSmart(id) ? ` · ${t('smart.mark')}` : ''}
          </span>
        </span>
        <div className="folder-content">
          <span className="folder-name" aria-hidden>
            {name}
          </span>
          {shown.length > 0 && (
            <ul className="folder-kids" aria-label={t('folders.kids', { name })}>
              {shown.map((k) => (
                <li key={k.collection.id}>
                  <KidChip kid={k} />
                </li>
              ))}
              {more > 0 && (
                <li className="folder-kid is-more" data-folder-more={more}>
                  <span aria-hidden>{t('folders.more', { count: more })}</span>
                  <span className="sr-only">{t('folders.moreLabel', { count: more })}</span>
                </li>
              )}
            </ul>
          )}
          {touch && near && pictures.length > 0 && (
            <span className="folder-thumbs" aria-hidden data-folder-thumbs="">
              {pictures.map((p) => (
                <span key={p.item.id} className="folder-thumb" data-folder-thumb={p.item.id}>
                  <AssetImage
                    asset={p.thumb}
                    alt=""
                    tint={p.dominant}
                    className="size-full rounded-[2px]"
                  />
                </span>
              ))}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** A drop target's handlers that keep the drag to themselves (the folder under them never sees it). */
function own(props: DropProps): DropProps {
  const stop =
    <E extends { stopPropagation(): void }>(h: (e: E) => void) =>
    (e: E) => {
      e.stopPropagation();
      h(e);
    };
  return {
    ...props,
    onDragEnter: stop(props.onDragEnter),
    onDragOver: stop(props.onDragOver),
    onDragLeave: stop(props.onDragLeave),
    onDrop: stop(props.onDrop),
  };
}

/** A subcollection chip: its own link, and a drop target of its own (R-28). */
function KidChip({ kid }: { kid: FolderKid }) {
  const name = kid.collection.name as string;
  const drop = own(useCollectionDrop(kid.collection.id).props);
  return (
    <a
      href={`#/c/${encodeURIComponent(kid.collection.id)}`}
      className="folder-kid"
      data-folder-kid={kid.collection.id}
      aria-label={t('home.cardLabel', { name, count: kid.count })}
      {...drop}
    >
      <span className="folder-kid-name">{name}</span>
      <span className="folder-kid-count tabular-nums">{kid.count}</span>
    </a>
  );
}

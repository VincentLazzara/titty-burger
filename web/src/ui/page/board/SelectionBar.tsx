// The selection's popover on a whiteboard (the user, 2026-11-29: "Tapping on text to change the
// font or editing text is absolutely fucking atrocious", "drag select text, edit all of them
// together. Then easy grouping"). In place of Excalidraw's properties panel (a tall column at the
// board's left edge that scrolled inside a board 480 px high), a small glass bar stands next to
// what is selected: the font from the board's set, the size (S, M, L, XL), the ink and the paper,
// the alignment, "Group" or "Ungroup", and "Open" for a pinned item. Every change reaches every
// selected text at once, the text inside selected notes and shapes too (notes.ts textTargets).
// It stands above the selection, else below, and never over the board's title or its dock
// (barBox; round 2); BoardStage does the changes.
//
// It never takes the focus from the text being typed: its buttons keep the pointer's press to
// themselves, so a size or an alignment changes while the text stays open. A menu (the font, the
// colours) takes the focus as menus do, and the text is done then; the change still reaches it.
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  ChevronDown,
  Group,
  Ungroup,
  type LucideIcon,
} from 'lucide-react';
import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/ui/kit/menu';
import { Tip, TipProvider } from '@/ui/kit/popover';
import { FONTS, INKS, PAPERS, SIZES, type SelectionInfo } from './notes';

export type Align = 'left' | 'center' | 'right';

/** A box in the board's pixels (from its top left). */
export interface BarBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What is selected, on the board: its box in the board's pixels. */
export type BarPlace = BarBounds;

/** Where the bar stands: its top left in the board's pixels, and which side of the selection. */
export interface BarSpot {
  left: number;
  top: number;
  side: 'above' | 'below';
}

/** The bar's gap from the selection, and from the board's edges and its chrome, in px. */
const BAR_GAP = 12;
const EDGE = 8;

/** Where a selection's `bounds` (scene units) is on the board, at its scroll and zoom. */
export function barPlace(
  bounds: { x: number; y: number; width: number; height: number },
  view: { scrollX: number; scrollY: number; zoom: number },
): BarPlace {
  const z = view.zoom;
  return {
    left: (bounds.x + view.scrollX) * z,
    top: (bounds.y + view.scrollY) * z,
    right: (bounds.x + bounds.width + view.scrollX) * z,
    bottom: (bounds.y + bounds.height + view.scrollY) * z,
  };
}

/**
 * Where a bar of `size` stands for the selection at `place` on a board of `room`: above the
 * selection, else below it, else (a selection taller than the view) at the board's top; centred
 * on it as far as the board's edges allow. It never covers `avoid`, the board's own chrome (its
 * title at the top left, its dock at the bottom; round 2, 2026-11-29: the bar stood over the
 * title of a board whose notes were selected near its top left). Where it would, it moves along
 * beside what it would cover while it still stands over the selection, else it takes the next
 * side; at the board's top it goes under them.
 */
export function barBox(
  place: BarPlace,
  size: { width: number; height: number },
  room: { width: number; height: number },
  avoid: readonly BarBounds[],
): BarSpot {
  const { width: w, height: h } = size;
  const clampLeft = (x: number) => Math.max(EDGE, Math.min(room.width - w - EDGE, x));
  const hit = (left: number, top: number) =>
    avoid.find(
      (a) =>
        left < a.right + EDGE &&
        a.left - EDGE < left + w &&
        top < a.bottom + EDGE &&
        a.top - EDGE < top + h,
    );
  const centred = clampLeft((place.left + place.right) / 2 - w / 2);
  /** A left for the bar at `top`: centred, else beside what it would cover, over the selection. */
  const across = (top: number): number | null => {
    if (!hit(centred, top)) return centred;
    const beside = avoid
      .flatMap((a) => [a.right + EDGE, a.left - EDGE - w])
      .filter((x) => x >= EDGE && x + w <= room.width - EDGE)
      .filter((x) => x < place.right && x + w > place.left)
      .sort((a, b) => Math.abs(a - centred) - Math.abs(b - centred));
    return beside.find((x) => !hit(x, top)) ?? null;
  };
  const inside = (top: number) => top >= EDGE && top + h <= room.height - EDGE;
  const above = place.top - BAR_GAP - h;
  if (inside(above)) {
    const left = across(above);
    if (left !== null) return { left, top: above, side: 'above' };
  }
  const below = place.bottom + BAR_GAP;
  if (inside(below)) {
    const left = across(below);
    if (left !== null) return { left, top: below, side: 'below' };
  }
  // At the board's top, under the chrome there (the title) when it would cover it.
  let top = EDGE;
  for (let i = 0; i <= avoid.length; i++) {
    const a = hit(centred, top);
    if (!a) break;
    top = a.bottom + EDGE;
  }
  return { left: across(top) ?? centred, top, side: 'above' };
}

/**
 * Where the bar keeps clear of `el`, from `frame`'s corner: the box it is laid out in joined with
 * the box it is drawn in. A translate on the board's chrome is either a fade (the title slides
 * 4 px into its place as it shows, so its place is where it is laid out) or a placement (a board
 * narrower than 640 px centres its dock with `translate: -50%`, so its place is where it is
 * drawn; review of round 2, 2026-11-29: measured as laid out, the dock stood 152 px right of where
 * it is drawn and the bar stood on its Select tile). Both boxes hold its place, either way.
 */
function chromeBox(el: HTMLElement, frame: DOMRect): BarBounds {
  const parent = el.offsetParent as HTMLElement | null;
  const p = parent?.getBoundingClientRect();
  const left = (p ? p.left + parent!.clientLeft : 0) + el.offsetLeft - frame.left;
  const top = (p ? p.top + parent!.clientTop : 0) + el.offsetTop - frame.top;
  const laid = { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
  const drawn = el.getBoundingClientRect();
  if (!drawn.width || !drawn.height) return laid;
  return {
    left: Math.min(laid.left, drawn.left - frame.left),
    top: Math.min(laid.top, drawn.top - frame.top),
    right: Math.max(laid.right, drawn.right - frame.left),
    bottom: Math.max(laid.bottom, drawn.bottom - frame.top),
  };
}

export interface SelectionBarProps {
  info: SelectionInfo;
  place: BarPlace;
  /** The selected item's title, for "Open". */
  itemTitle?: string | null;
  /** Where its tips and menus are drawn (the board's dialog, for full screen). */
  container: HTMLElement | null;
  /** The board's own chrome the bar never covers (its title and its dock). */
  avoid?: () => readonly (HTMLElement | null | undefined)[];
  onFont(id: number): void;
  onSize(px: number): void;
  onAlign(align: Align): void;
  onInk(hex: string): void;
  onPaper(hex: string): void;
  onGroup(): void;
  onUngroup(): void;
  onOpen(itemId: string): void;
}

const ALIGNS: { key: Align; icon: LucideIcon }[] = [
  { key: 'left', icon: AlignLeft },
  { key: 'center', icon: AlignCenter },
  { key: 'right', icon: AlignRight },
];

/** A press that stays on the bar: the text being typed keeps the focus. */
const keepFocus = (e: PointerEvent) => e.preventDefault();

function BarButton({
  label,
  shortcut,
  pressed,
  container,
  className,
  onClick,
  children,
  ...rest
}: {
  label: string;
  shortcut?: string;
  pressed?: boolean;
  container: HTMLElement | null;
  className?: string;
  onClick(): void;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <Tip label={label} shortcut={shortcut} side="top" container={container}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        aria-keyshortcuts={
          shortcut ? shortcut.replace('⇧', 'Shift+').replace('⌘', 'Meta+') : undefined
        }
        className={cn('board-sel-btn', className)}
        onPointerDown={keepFocus}
        onClick={onClick}
        {...rest}
      >
        {children}
      </button>
    </Tip>
  );
}

function Swatch({ hex }: { hex: string }) {
  return <span className="board-swatch" style={{ '--swatch': hex } as CSSProperties} aria-hidden />;
}

export function SelectionBar({
  info,
  place,
  itemTitle,
  container,
  avoid,
  onFont,
  onSize,
  onAlign,
  onInk,
  onPaper,
  onGroup,
  onUngroup,
  onOpen,
}: SelectionBarProps) {
  const text = info.texts.length > 0;
  const inked = text || info.inks.length > 0;
  const papered = info.papers.length > 0;
  const font = FONTS.find((f) => f.id === info.font);
  const parts: ReactNode[] = [];

  if (text) {
    parts.push(
      <div key="text" className="board-sel-group">
        <Menu modal={false}>
          <Tip label={t('page.board.sel.font')} side="top" container={container}>
            <MenuTrigger asChild>
              <button
                type="button"
                className="board-sel-btn board-sel-font"
                aria-label={t('page.board.sel.font')}
                data-sel="font"
              >
                <span style={{ fontFamily: font ? `"${font.css}"` : undefined }}>
                  {font ? t(`page.board.font.${font.key}`) : t('page.board.sel.mixed')}
                </span>
                <ChevronDown aria-hidden className="size-3 opacity-60" />
              </button>
            </MenuTrigger>
          </Tip>
          <MenuContent container={container} side="top" align="start" className="min-w-[160px]">
            <MenuRadioGroup
              value={font ? String(font.id) : ''}
              onValueChange={(v) => onFont(Number(v))}
            >
              {FONTS.map((f) => (
                <MenuRadioItem key={f.id} value={String(f.id)} data-font={f.key}>
                  <span style={{ fontFamily: `"${f.css}"` }}>{t(`page.board.font.${f.key}`)}</span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
        <div className="board-sel-seg" role="group" aria-label={t('page.board.sel.size')}>
          {SIZES.map((s) => (
            <BarButton
              key={s.key}
              label={t(`page.board.size.${s.key}`)}
              pressed={info.size === s.px}
              container={container}
              className="board-sel-size"
              data-size={s.key}
              onClick={() => onSize(s.px)}
            >
              {t(`page.board.size.${s.key}.short`)}
            </BarButton>
          ))}
        </div>
        <div className="board-sel-seg" role="group" aria-label={t('page.board.sel.align')}>
          {ALIGNS.map(({ key, icon: Icon }) => (
            <BarButton
              key={key}
              label={t(`page.board.align.${key}`)}
              pressed={info.align === key}
              container={container}
              data-align={key}
              onClick={() => onAlign(key)}
            >
              <Icon aria-hidden className="size-4" strokeWidth={1.75} />
            </BarButton>
          ))}
        </div>
      </div>,
    );
  }

  if (inked || papered) {
    parts.push(
      <Menu key="colour" modal={false}>
        <Tip label={t('page.board.sel.colour')} side="top" container={container}>
          <MenuTrigger asChild>
            <button
              type="button"
              className="board-sel-btn"
              aria-label={t('page.board.sel.colour')}
              data-sel="colour"
            >
              <span className="board-sel-colours" aria-hidden>
                {inked && <Swatch hex={INKS[0].hex} />}
                {papered && <Swatch hex={PAPERS[0].hex} />}
              </span>
              <ChevronDown aria-hidden className="size-3 opacity-60" />
            </button>
          </MenuTrigger>
        </Tip>
        <MenuContent container={container} side="top" align="center" className="board-colours">
          {inked && (
            <div className="board-colours-row" role="group" aria-label={t('page.board.sel.ink')}>
              <span className="board-colours-label">{t('page.board.sel.ink')}</span>
              {INKS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className="board-colour"
                  aria-label={t(`color.${c.name}`)}
                  data-ink={c.name}
                  onClick={() => onInk(c.hex)}
                >
                  <Swatch hex={c.hex} />
                </button>
              ))}
            </div>
          )}
          {papered && (
            <div className="board-colours-row" role="group" aria-label={t('page.board.sel.paper')}>
              <span className="board-colours-label">{t('page.board.sel.paper')}</span>
              {PAPERS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className="board-colour"
                  aria-label={t(`color.${c.name}`)}
                  data-paper={c.name}
                  onClick={() => onPaper(c.hex)}
                >
                  <Swatch hex={c.hex} />
                </button>
              ))}
            </div>
          )}
        </MenuContent>
      </Menu>,
    );
  }

  // One of Excalidraw's own groups (no cell yet) offers both: Group gives it its cell.
  if (info.groupable || info.ungroupable) {
    parts.push(
      <div key="grouping" className="board-sel-seg">
        {info.groupable && (
          <BarButton
            label={t('page.board.sel.group')}
            shortcut="⌘G"
            container={container}
            className="board-sel-wide"
            data-sel="group"
            onClick={onGroup}
          >
            <Group aria-hidden className="size-4" strokeWidth={1.75} />
            <span>{t('page.board.sel.group')}</span>
          </BarButton>
        )}
        {info.ungroupable && (
          <BarButton
            label={t('page.board.sel.ungroup')}
            shortcut="⇧⌘G"
            container={container}
            className="board-sel-wide"
            data-sel="ungroup"
            onClick={onUngroup}
          >
            <Ungroup aria-hidden className="size-4" strokeWidth={1.75} />
            <span>{t('page.board.sel.ungroup')}</span>
          </BarButton>
        )}
      </div>,
    );
  }

  if (info.item) {
    const item = info.item;
    const label = t('page.board.openItem', { title: itemTitle || t('page.board.gone') });
    parts.push(
      <BarButton
        key="open"
        label={label}
        container={container}
        className="board-sel-wide"
        data-board-open=""
        onClick={() => onOpen(item)}
      >
        <span>{t('page.board.sel.open')}</span>
        <ArrowUpRight aria-hidden className="size-3.5" />
      </BarButton>,
    );
  }

  // Kept inside the board, its middle over the selection's as far as the board's edges allow,
  // and clear of the board's title and dock (barBox).
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const frame = el?.parentElement;
    if (!el || !frame?.clientWidth) return;
    const at = frame.getBoundingClientRect();
    const keep = (avoid?.() ?? []).flatMap((a) =>
      a && a.offsetWidth && a.offsetHeight ? [chromeBox(a, at)] : [],
    );
    const spot = barBox(
      place,
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: frame.clientWidth, height: frame.clientHeight },
      keep,
    );
    el.style.left = `${Math.round(spot.left)}px`;
    el.style.top = `${Math.round(spot.top)}px`;
    el.dataset.side = spot.side;
  });

  if (!parts.length) return null;
  return (
    <TipProvider delayDuration={500}>
      <div
        role="toolbar"
        aria-label={t('page.board.sel.label', { count: info.count })}
        className="board-sel"
        data-count={info.count}
        ref={root}
        onPointerDown={keepFocus}
      >
        {parts.flatMap((p, i) =>
          i === 0 ? [p] : [<span key={`sep${i}`} className="board-sel-sep" aria-hidden />, p],
        )}
      </div>
    </TipProvider>
  );
}

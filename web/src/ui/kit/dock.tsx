// The docks: one tool dock for the editors (a collection page, a board, a notebook) and one app dock
// for the library's actions (the selection bar, the open item's actions), so every surface shows
// its tools the same way. Both are trays of 44 px tiles styled in styles/dock.css on the design
// tokens, and both speak one language (design review, 2026-11-13): every tile is named by its
// label and explained by the app's Tip (with its key, when it has one), and every tile answers the
// pointer the same calm way, a background change and a press, never a lift that moves the target.
// A vertical dock sits in the right gutter, so its tips open to the left. Reduced motion keeps
// every state and drops the press.
//
// A dock of tools or actions is a toolbar, not navigation (a page with two boards would otherwise
// have two "Board tools" landmarks): a <div role="toolbar">, since ARIA does not allow that role
// on a <nav>. It is one Tab stop with a roving tab index: only the current tile (the last one
// focused, else the first enabled one) has tabIndex 0, the others -1, and the arrows along the
// dock (and Home, End) move between its tiles and stop there, so the canvas, the grid or the
// overlay behind it does not take them as well. Tiles come and go with the selection: when the
// current one goes, or is disabled, the first enabled tile takes the stop.
import type { LucideIcon } from 'lucide-react';
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ButtonHTMLAttributes,
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '@/lib/cn';
import { Tip, TipProvider } from './popover';
import '@/styles/dock.css';

export type DockOrientation = 'vertical' | 'horizontal';
type TipSide = 'top' | 'bottom' | 'left' | 'right';

const DockContext = createContext<{
  orientation: DockOrientation;
  tipSide: TipSide;
  tipContainer?: HTMLElement | null;
}>({
  orientation: 'horizontal',
  tipSide: 'top',
});

/** The tiles of `root` a key or Tab may reach: its own, enabled and shown. */
function reachable(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('.dock-tile')).filter(
    (b) => !b.disabled && !b.closest('[hidden]') && b.closest('.dock') === root,
  );
}

/**
 * The toolbar's keys: the arrows along the dock (and Home, End) move the focus between its enabled
 * tiles, wrapping at the ends. Only from a tile in the dock itself: a menu opened from a tile is
 * portalled elsewhere in the page, though React bubbles its keys through here.
 */
function moveAlong(e: KeyboardEvent<HTMLElement>, orientation: DockOrientation) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const root = e.currentTarget;
  const from = e.target as HTMLElement;
  if (!root.contains(from) || !from.classList.contains('dock-tile')) return;
  const back = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  const ahead = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  if (e.key !== back && e.key !== ahead && e.key !== 'Home' && e.key !== 'End') return;
  const tiles = reachable(root);
  const at = tiles.indexOf(from as HTMLButtonElement);
  if (at < 0) return;
  const to =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? tiles.length - 1
        : (at + (e.key === ahead ? 1 : -1) + tiles.length) % tiles.length;
  e.preventDefault();
  e.stopPropagation();
  tiles[to]?.focus();
}

/**
 * The roving tab stop of a toolbar dock: the current tile (the last focused, while it is still
 * there and enabled; else the first enabled one) has tabIndex 0 and every other tile -1, so the
 * dock is one Tab stop that comes back to where the user left it. It settles after every render
 * of the dock and whenever a tile comes, goes or is disabled. Returns the dock's focus handler.
 */
function useRovingTiles(ref: RefObject<HTMLElement | null>, on: boolean) {
  const current = useRef<HTMLElement | null>(null);
  const settle = useCallback(() => {
    const root = ref.current;
    if (!root || !on) return;
    const tiles = reachable(root);
    const at =
      current.current && tiles.includes(current.current as HTMLButtonElement)
        ? current.current
        : (tiles[0] ?? null);
    current.current = at;
    for (const b of root.querySelectorAll<HTMLButtonElement>('.dock-tile')) {
      if (b.closest('.dock') !== root) continue;
      const want = b === at ? 0 : -1;
      if (b.tabIndex !== want) b.tabIndex = want;
    }
  }, [ref, on]);
  useLayoutEffect(settle);
  useEffect(() => {
    const root = ref.current;
    if (!root || !on || typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(settle);
    watch.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden'],
    });
    return () => watch.disconnect();
  }, [ref, on, settle]);
  return (e: FocusEvent<HTMLElement>) => {
    const tile = (e.target as HTMLElement).closest?.<HTMLElement>('.dock-tile');
    if (!on || !tile || tile.closest('.dock') !== ref.current) return;
    current.current = tile;
    settle();
  };
}

type ButtonRest = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children' | 'aria-label' | 'aria-pressed' | 'type' | 'title'
>;

/**
 * The tool dock: a labelled toolbar of DockTools. Vertical docks sit in the right gutter and show
 * their tips on the left; a horizontal one shows them on `tipSide` ('top' unless told). A dock
 * inside a modal dialog (a full-screen board) draws its tips in `tipContainer`, or they would sit
 * under the dialog. The label names the dock among others like it ("Board tools: Sketches").
 */
export function ToolDock({
  orientation = 'vertical',
  label,
  tipSide,
  tipContainer,
  className,
  children,
}: {
  orientation?: DockOrientation;
  label: string;
  tipSide?: TipSide;
  tipContainer?: HTMLElement | null;
  className?: string;
  children: ReactNode;
}) {
  const side = tipSide ?? (orientation === 'vertical' ? 'left' : 'top');
  const ref = useRef<HTMLDivElement>(null);
  const onFocus = useRovingTiles(ref, true);
  return (
    <DockContext.Provider value={{ orientation, tipSide: side, tipContainer }}>
      <TipProvider delayDuration={400}>
        <div
          ref={ref}
          role="toolbar"
          aria-label={label}
          aria-orientation={orientation}
          data-orientation={orientation}
          className={cn('dock dock-tools', className)}
          onKeyDown={(e) => moveAlong(e, orientation)}
          onFocus={onFocus}
        >
          {children}
        </div>
      </TipProvider>
    </DockContext.Provider>
  );
}

export interface DockToolProps extends ButtonRest {
  icon: LucideIcon;
  label: string;
  /** On or off, for a tool that toggles (a mode, a panel); leave it out for a one-shot action. */
  active?: boolean;
  /** 'more' is the rose tile for the overflow ("all tools") action. */
  tone?: 'default' | 'more';
  /** A key hint shown in the tip after the label ("⌘K"). */
  shortcut?: string;
}

/** A 44 px tool tile. It forwards its ref and props, so a PopoverTrigger or MenuTrigger can wrap it. */
export const DockTool = forwardRef<HTMLButtonElement, DockToolProps>(
  ({ icon: Icon, label, active, tone = 'default', shortcut, className, ...rest }, ref) => {
    const { tipSide, tipContainer } = useContext(DockContext);
    return (
      <Tip label={label} shortcut={shortcut} side={tipSide} container={tipContainer}>
        <button
          ref={ref}
          type="button"
          aria-label={label}
          aria-pressed={active === undefined ? undefined : active}
          data-tone={tone === 'default' ? undefined : tone}
          className={cn('dock-tile dock-tool', className)}
          {...rest}
        >
          <Icon aria-hidden strokeWidth={1.75} />
        </button>
      </Tip>
    );
  },
);
DockTool.displayName = 'DockTool';

/** A thin rule between groups of tools; it turns with the dock. */
export function DockSeparator({ className }: { className?: string }) {
  const { orientation } = useContext(DockContext);
  return (
    <div
      role="separator"
      aria-orientation={orientation === 'vertical' ? 'horizontal' : 'vertical'}
      className={cn('dock-sep', className)}
    />
  );
}

/**
 * The app dock: a horizontal tray of AppDockItems (and AppDockCounts). A nav unless told
 * otherwise; a dock of actions on a selection passes role="toolbar", so the grid's keys leave its
 * buttons alone and it is not announced as navigation, and it is then a <div> (ARIA allows no
 * toolbar on a <nav>) with the toolbar's arrow keys and its one roving Tab stop. Other attributes
 * go on the root. `variant` 'inline' drops the frosted tray, for a dock that stands in a column of
 * its own rather than floating over content; 'row' is the open item's action row (quiet icon
 * buttons beside one labeled `.dock-primary`). With `heightVar`, the dock
 * keeps its height (one row of tiles or two, when they wrap) in that CSS variable on the root
 * element while it is up, for what must clear it (the toasts).
 */
export function AppDock({
  label,
  className,
  children,
  heightVar,
  variant = 'float',
  tipSide = 'top',
  onKeyDown,
  onFocus,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, 'aria-label' | 'children'> & {
  label: string;
  className?: string;
  children: ReactNode;
  heightVar?: `--${string}`;
  variant?: 'float' | 'inline' | 'row';
  tipSide?: TipSide;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!heightVar || !el) return;
    const root = document.documentElement;
    // offsetHeight, not the rect: a dock rising into place (a transform) keeps its height.
    const set = () => root.style.setProperty(heightVar, `${el.offsetHeight}px`);
    set();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(set);
    watch?.observe(el);
    return () => {
      watch?.disconnect();
      root.style.removeProperty(heightVar);
    };
  }, [heightVar]);

  const toolbar = rest.role === 'toolbar';
  const roving = useRovingTiles(ref, toolbar);
  const Tag = rest.role ? 'div' : 'nav';
  return (
    <DockContext.Provider value={{ orientation: 'horizontal', tipSide }}>
      <TipProvider delayDuration={400}>
        <Tag
          {...rest}
          ref={ref as never}
          aria-label={label}
          aria-orientation={toolbar ? 'horizontal' : undefined}
          data-orientation="horizontal"
          data-variant={variant === 'float' ? undefined : variant}
          className={cn('dock dock-app', className)}
          onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
            onKeyDown?.(e);
            if (toolbar && !e.defaultPrevented) moveAlong(e, 'horizontal');
          }}
          onFocus={(e: FocusEvent<HTMLElement>) => {
            onFocus?.(e);
            roving(e);
          }}
        >
          {children}
        </Tag>
      </TipProvider>
    </DockContext.Provider>
  );
}

export interface AppDockItemProps extends ButtonRest {
  icon: LucideIcon;
  label: string;
  /** On or off, for an item that toggles; leave it out for a one-shot action. */
  active?: boolean;
  /**
   * Drawn as on (the filled tile) without a pressed state, for an action whose name changes with
   * its state ("Mark as read" / "Mark as unread"): the name says it, so it is not also pressed.
   */
  on?: boolean;
  tone?: 'default' | 'accent' | 'danger';
  /** A small count or mark on the tile's corner. It is not read out: put what matters in `label`. */
  badge?: ReactNode;
  /** A key hint shown in the tip after the label. */
  shortcut?: string;
}

/**
 * An app dock tile: the same tile, Tip and hover as the tool dock's. It forwards its ref and
 * props, so a MenuTrigger can wrap it.
 */
export const AppDockItem = forwardRef<HTMLButtonElement, AppDockItemProps>(
  (
    { icon: Icon, label, active, on, tone = 'default', badge, shortcut, className, ...rest },
    ref,
  ) => {
    const { tipSide, tipContainer } = useContext(DockContext);
    return (
      <Tip label={label} shortcut={shortcut} side={tipSide} container={tipContainer}>
        <button
          ref={ref}
          type="button"
          aria-label={label}
          aria-pressed={active === undefined ? undefined : active}
          data-tone={tone === 'default' ? undefined : tone}
          data-active={on ? '' : undefined}
          className={cn('dock-tile dock-app-tile', className)}
          {...rest}
        >
          <Icon aria-hidden strokeWidth={1.75} />
          {badge !== undefined && badge !== null && badge !== false && (
            <span aria-hidden className="dock-badge">
              {badge}
            </span>
          )}
        </button>
      </Tip>
    );
  },
);
AppDockItem.displayName = 'AppDockItem';

/** A count in the app dock ("3 of 12 selected"); pass text that is already through t(). */
export function AppDockCount({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { children: ReactNode }) {
  return (
    <span className={cn('dock-count', className)} {...rest}>
      {children}
    </span>
  );
}

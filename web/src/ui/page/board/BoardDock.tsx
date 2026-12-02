// A whiteboard's one toolbar (the user, 2026-11-29: "Why do we have 2 toolbars and the main one is
// right in my fucking face … Make the icons pinned bottom / bottom right. Do we really need that
// many icons?? How many fucking add image buttons do we need"). A compact glass dock pinned to the
// board's bottom right (bottom centre on a narrow board), in place of Excalidraw's toolbar, its
// menu, its zoom and undo bars and the board's old title bar. It holds the tools a board is made
// with and nothing else: Select, Hand, Note, Column, Text, a Shape (rectangle, ellipse, diamond or
// line, one tile), Arrow, Draw and Eraser; the one "Add from collection"; the zoom, which fits the
// board when pressed; and full screen. Undo and redo are the keys (⌘Z, ⇧⌘Z), and so is the lock (Q).
// Each tile's tip is its name and its key ("Note", N).
//
// BoardStage renders it inside Excalidraw (a child of <Excalidraw>), so the keys pressed on a tile
// reach Excalidraw and its theme applies. The pressed tile follows Excalidraw's active tool,
// whether a tile or a key chose it: BoardStage hands every app state to useDockTool, which renders
// only when the tool changes (onChange fires on every pointer move). A tile clicked with the
// pointer gives the canvas the focus back, so the keys go on working; one pressed with the
// keyboard keeps the focus. Enter and Space stay on the dock: they press the tile, and Excalidraw
// would take Space for panning. The keys in a menu stay in the menu too.
//
// Note and Column are the board's own tools (Excalidraw's custom tools): the next press on the
// board puts one there (BoardStage). A narrow board (under COMPACT_BOARD: a phone, a tablet's
// column) keeps Select, Hand, Note, Text and Draw as tiles and puts Column, the shapes, Arrow and
// Eraser in one menu.
//
// The dock shows on intent, never at rest (round 3, 2026-12-01; the user, of the toolbar on
// 2026-11-29: "right in my face", and of quick buttons on 2026-12-01: "Not on by default"): while
// the pointer is over the board or the focus is in it (board.css), while a tool other than Select
// is on or something is selected (dockIntent, BoardStage), while the picker is open or the board
// is full screen (boardChrome, in BoardBlock). On a touch screen, only once the board is tapped into
// ("Tap to edit"). Hidden, it is faded, not removed: Tab still reaches it, its keys still work,
// and the board still leaves it room when it fits what it holds.
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  Circle,
  Columns3,
  Diamond,
  Eraser,
  Hand,
  ImagePlus,
  Maximize2,
  Minimize2,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Shapes,
  Slash,
  Square,
  StickyNote,
  Type,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { t } from '@/messages/t';
import { DockSeparator, DockTool, ToolDock } from '@/ui/kit/dock';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';

/** The board's own tools, as Excalidraw's custom tools (BoardStage places them). */
export type CustomTool = 'note' | 'column';
export type ShapeTool = 'rectangle' | 'ellipse' | 'diamond' | 'line';
export type DockToolType =
  'selection' | 'hand' | 'text' | 'arrow' | 'freedraw' | 'eraser' | ShapeTool | CustomTool;

/** Excalidraw's active tool, as the dock shows it (a custom tool by its own name). */
export interface DockToolState {
  type: string;
  locked: boolean;
}

/** The part of Excalidraw's API the dock drives. */
export type DockApi = Pick<ExcalidrawImperativeAPI, 'setActiveTool' | 'getAppState'>;

interface ToolDef {
  type: DockToolType;
  icon: LucideIcon;
  label: string;
  /** Excalidraw's key for it (or the board's, for Note and Column): key bindings, not text. */
  key: string;
}

const CUSTOM: ReadonlySet<string> = new Set<CustomTool>(['note', 'column']);

/** Sets a tool on Excalidraw: its own by type, the board's as a custom tool. */
export function setTool(api: DockApi, type: DockToolType): void {
  if (CUSTOM.has(type)) api.setActiveTool({ type: 'custom', customType: type });
  else api.setActiveTool({ type: type as Exclude<DockToolType, CustomTool> });
}

const LABEL: Record<DockToolType, string> = {
  selection: 'select',
  hand: 'hand',
  note: 'note',
  column: 'column',
  text: 'text',
  rectangle: 'rectangle',
  ellipse: 'ellipse',
  diamond: 'diamond',
  line: 'line',
  arrow: 'arrow',
  freedraw: 'draw',
  eraser: 'eraser',
};

function tools(): Record<DockToolType, ToolDef> {
  const def = (type: DockToolType, icon: LucideIcon, key: string): ToolDef => ({
    type,
    icon,
    key,
    label: t(`page.board.tool.${LABEL[type]}`),
  });
  return {
    selection: def('selection', MousePointer2, 'V'),
    hand: def('hand', Hand, 'H'),
    note: def('note', StickyNote, 'N'),
    column: def('column', Columns3, 'C'),
    text: def('text', Type, 'T'),
    rectangle: def('rectangle', Square, 'R'),
    ellipse: def('ellipse', Circle, 'O'),
    diamond: def('diamond', Diamond, 'D'),
    line: def('line', Slash, 'L'),
    arrow: def('arrow', MoveUpRight, 'A'),
    freedraw: def('freedraw', Pencil, 'P'),
    eraser: def('eraser', Eraser, 'E'),
  };
}

const SHAPES: ShapeTool[] = ['rectangle', 'ellipse', 'diamond', 'line'];
/** The tiles of a wide board, in order; the shapes are one tile after Text. */
const WIDE: (DockToolType | 'shape')[] = [
  'selection',
  'hand',
  'note',
  'column',
  'text',
  'shape',
  'arrow',
  'freedraw',
  'eraser',
];
/** A narrow board's tiles; the rest go in its menu. */
const NARROW: DockToolType[] = ['selection', 'hand', 'note', 'text', 'freedraw'];
const NARROW_MENU: DockToolType[] = ['column', ...SHAPES, 'arrow', 'eraser'];

/** A board narrower than this gets the compact dock. */
export const COMPACT_BOARD = 640;

const SELECTION: DockToolState = { type: 'selection', locked: false };

/** The dock's view of an app state's active tool. */
export function toolOf(s: Pick<AppState, 'activeTool'>): DockToolState {
  const a = s.activeTool;
  const type = a.type === 'custom' ? (a.customType ?? 'custom') : a.type;
  return { type, locked: Boolean(a.locked) };
}

/**
 * The active tool for the dock, and the function that takes each app state Excalidraw reports: a
 * render only when the tool or its lock changes.
 */
export function useDockTool(): [DockToolState, (s: Pick<AppState, 'activeTool'>) => void] {
  const [tool, setToolState] = useState<DockToolState>(SELECTION);
  const last = useRef<DockToolState>(SELECTION);
  const see = useCallback((s: Pick<AppState, 'activeTool'>) => {
    const next = toolOf(s);
    if (next.type === last.current.type && next.locked === last.current.locked) return;
    last.current = next;
    setToolState(next);
  }, []);
  return [tool, see];
}

type SelectionState = Pick<AppState, 'selectedElementIds' | 'editingTextElement'>;

/** Something is selected on the board: an element, or a text being typed. */
export function selectedOf(s: SelectionState): boolean {
  return Object.values(s.selectedElementIds).some(Boolean) || Boolean(s.editingTextElement);
}

/** Whether something is selected, from each app state Excalidraw reports: a render on a change. */
export function useSelected(): [boolean, (s: SelectionState) => void] {
  const [on, setOn] = useState(false);
  const last = useRef(false);
  const see = useCallback((s: SelectionState) => {
    const next = selectedOf(s);
    if (next === last.current) return;
    last.current = next;
    setOn(next);
  }, []);
  return [on, see];
}

/** The board's own state asks for the dock: a tool other than Select, or a selection. */
export function dockIntent({
  tool,
  selected,
}: {
  tool: DockToolState;
  selected: boolean;
}): boolean {
  return tool.type !== 'selection' || selected;
}

export function BoardDock({
  api,
  tool,
  name,
  pickerOpen = false,
  compact = false,
  zoom,
  full = false,
  onFocusCanvas,
  onPick,
  onFit,
  onToggleFull,
  tipContainer,
}: {
  api: DockApi | null;
  tool: DockToolState;
  /** The board's name, which names its toolbar among the page's others. */
  name?: string;
  /** The item picker is open over "Add from collection". */
  pickerOpen?: boolean;
  /** A narrow board: five tiles and a menu with the rest (COMPACT_BOARD). */
  compact?: boolean;
  /** The zoom now, in percent; left out, no zoom tile. */
  zoom?: number;
  /** The board is full screen. */
  full?: boolean;
  /** Gives the canvas the focus back after a tile clicked with the pointer. */
  onFocusCanvas(): void;
  /** "Add from collection": opens the item picker over the tile. */
  onPick(anchor: HTMLElement): void;
  /** Zooms to show everything. */
  onFit?(): void;
  onToggleFull?(): void;
  /** Where the tips and the menus are drawn (the board's dialog, for full screen). */
  tipContainer: HTMLElement | null;
}) {
  // A tool picked from a menu with the pointer: the canvas takes the focus as the menu closes.
  const pointerPick = useRef(false);
  // A click from the keyboard has no pointer (detail 0): the focus stays on the dock.
  const settle = (e: MouseEvent) => {
    if (e.detail > 0) onFocusCanvas();
  };
  const choose = (type: DockToolType) => (e: MouseEvent) => {
    if (api) setTool(api, type);
    settle(e);
  };
  // The shape tile wears the last shape picked.
  const [lastShape, setLastShape] = useState<ShapeTool>('rectangle');
  const shapeOn = SHAPES.find((s) => s === tool.type);
  if (shapeOn && shapeOn !== lastShape) setLastShape(shapeOn);

  // Enter and Space press the tile; Excalidraw would take them too (Space pans).
  const keepKeys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
  };

  const defs = tools();
  const tile = ({ type, icon, label, key }: ToolDef) => (
    <DockTool
      key={type}
      icon={icon}
      label={label}
      shortcut={key}
      aria-keyshortcuts={key}
      active={tool.type === type}
      disabled={!api}
      data-tool={type}
      onKeyDown={keepKeys}
      onClick={choose(type)}
    />
  );

  /** A tile that opens a menu of tools (the shapes; a narrow board's rest). */
  const menuTile = (key: string, list: DockToolType[], icon: LucideIcon, label: string) => {
    const on = list.find((x) => x === tool.type);
    return (
      <Menu key={key} modal={false}>
        <MenuTrigger asChild>
          <DockTool
            icon={on ? defs[on].icon : icon}
            label={label}
            disabled={!api}
            data-tool={key}
            data-active={on ? '' : undefined}
            onKeyDown={keepKeys}
          />
        </MenuTrigger>
        <MenuContent
          container={tipContainer}
          side="top"
          align="center"
          onKeyDown={(e) => {
            pointerPick.current = false;
            e.stopPropagation();
          }}
          onPointerDown={() => (pointerPick.current = true)}
          onCloseAutoFocus={(e) => {
            if (!pointerPick.current) return;
            pointerPick.current = false;
            e.preventDefault();
            onFocusCanvas();
          }}
        >
          <MenuRadioGroup
            value={on ?? ''}
            onValueChange={(type) => api && setTool(api, type as DockToolType)}
          >
            {list.map((type) => {
              const { icon: Icon, label: l, key: k } = defs[type];
              return (
                <MenuRadioItem
                  key={type}
                  value={type}
                  icon={<Icon strokeWidth={1.75} />}
                  shortcut={k}
                  aria-keyshortcuts={k}
                  data-tool={type}
                >
                  {l}
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    );
  };

  const fullLabel = full ? t('page.board.exitFull') : t('page.board.full');
  return (
    <ToolDock
      orientation="horizontal"
      label={name ? t('page.board.toolsFor', { name }) : t('page.board.tools')}
      tipSide="top"
      tipContainer={tipContainer}
      className="board-dock"
    >
      {compact ? (
        <>
          {NARROW.map((type) => tile(defs[type]))}
          {menuTile('more', NARROW_MENU, Shapes, t('page.board.tool.more'))}
        </>
      ) : (
        WIDE.map((type) =>
          type === 'shape'
            ? menuTile('shape', SHAPES, defs[lastShape].icon, t('page.board.tool.shape'))
            : tile(defs[type]),
        )
      )}
      <DockSeparator />
      <DockTool
        icon={ImagePlus}
        label={t('page.board.addItems')}
        tone="more"
        disabled={!api}
        data-tool="add"
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        onKeyDown={keepKeys}
        onClick={(e) => onPick(e.currentTarget)}
      />
      {zoom !== undefined && onFit && (
        <Tip label={t('page.board.fit')} shortcut="⇧1" side="top" container={tipContainer}>
          <button
            type="button"
            className="dock-tile board-zoom"
            aria-label={t('page.board.zoomFit', { percent: zoom })}
            aria-keyshortcuts="Shift+1"
            disabled={!api}
            data-tool="fit"
            onKeyDown={keepKeys}
            onClick={(e) => {
              onFit();
              settle(e);
            }}
          >
            {t('page.board.zoom', { percent: zoom })}
          </button>
        </Tip>
      )}
      {onToggleFull && (
        <DockTool
          icon={full ? Minimize2 : Maximize2}
          label={fullLabel}
          shortcut={full ? t('page.board.esc') : undefined}
          active={full}
          data-tool="full"
          onKeyDown={keepKeys}
          onClick={() => onToggleFull()}
        />
      )}
    </ToolDock>
  );
}

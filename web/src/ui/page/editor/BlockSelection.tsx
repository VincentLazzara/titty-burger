// Blocks selected together on a page (E4, docs/quality/2026-11-29-first-use.md; the user,
// 2026-11-29: "Would like to drag select text, edit all of them together"). Each text block is its
// own editor, and a browser keeps a drag's text selection inside one editor, so a selection across
// lines is a selection of blocks, as in Notion and Craft:
//   drag from one block into another, Shift-click, Shift-↑/↓ at a block's first or last line,
//   or ⌘A twice                     selects blocks (Shift-↑/↓ and Shift-click then grow it)
//   Delete, Backspace               removes them, one undo step
//   ⌘C, ⌘X                          copies them as Markdown and HTML (paste.ts reads both back)
//   typing, ⌘V                      replaces them with what is typed or pasted
//   Tab, ⇧Tab, ⌘B, ⌘I               nests the list items, or bolds or slants all their text
//   ⌘Z, ⇧⌘Z                         the page's undo and redo
//   ↑ ↓ ← →, Return, Esc, a click   ends the selection (the arrows and Return put the caret at
//                                   its edge)
// While blocks are selected, the keyboard focus is on a hidden text field that holds them as
// Markdown, so the browser's own copy, cut and paste work and screen readers hear the count.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Block } from '@/core/page/model';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { usePage } from '../context';
import { indentOf, LIST_STYLES, MAX_INDENT } from './actions';
import { blocksToHtml, blocksToMarkdown, toggleMark } from './copy';
import { textDoc } from './extensions';
import { requestFocus } from './focus';
import { clipboardBlocks, MAX_PASTE_BLOCKS, newBlockProps } from './paste';

export interface BlockSelectionApi {
  /** The blocks selected, in page order. */
  ids: readonly string[];
  has(id: string): boolean;
  /** Selects the blocks from `anchor` to `head`, both in the list. */
  select(anchor: string, head: string): void;
  selectAll(): void;
  clear(): void;
}

export const BlockSelectionContext = createContext<BlockSelectionApi | null>(null);

/** The page's block selection; null outside a block list (a block drawn on its own). */
export const useBlockSelection = () => useContext(BlockSelectionContext);

type Range = { anchor: string; head: string };

/** Where a drag that may become a block selection started. */
type Press = { id: string; selecting: boolean };

const CONTROLS = '[data-drag-handle], .page-block-menu, .page-gap, button, a[href], input, select';

/**
 * A surface that owns its pointer and its selection: a whiteboard, a notebook, a row's cards, a
 * link or collection block (BlockShell marks every block that is not text or a divider), or any
 * element marked so inside a block. A press that starts there is its own: no block range, no
 * drag across blocks, and the focus stays (the whiteboard agent, 2026-11-29: a Shift-click on a
 * board's element selected the board block, and Delete would have deleted the whole board).
 */
export const OWN_POINTER = '[data-own-pointer]';

/**
 * The block list's selection: its context value, the props of the list's element (the pointer
 * gestures) and the hidden field that holds the keyboard focus while blocks are selected.
 */
export function useBlockSelectionRoot(): {
  api: BlockSelectionApi;
  rootProps: {
    ref: (el: HTMLDivElement | null) => void;
    onPointerDownCapture: (e: React.PointerEvent) => void;
    'data-selecting'?: '';
  };
  field: ReactNode;
} {
  const ctx = usePage();
  const { notify } = useApp();
  const live = useRef(ctx);
  live.current = ctx;
  const { blocks } = ctx;
  const [range, setRange] = useState<Range | null>(null);
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const press = useRef<Press | null>(null);

  const order = useMemo(() => blocks.map((b) => b.id), [blocks]);
  const ids = useMemo(() => {
    if (!range) return [];
    const a = order.indexOf(range.anchor);
    const h = order.indexOf(range.head);
    if (a < 0 || h < 0) return [];
    return order.slice(Math.min(a, h), Math.max(a, h) + 1);
  }, [range, order]);
  const active = ids.length > 0;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  // A block that went (deleted elsewhere, undone) ends the selection.
  useEffect(() => {
    if (range && !active) setRange(null);
  }, [range, active]);

  const clear = useCallback(() => setRange(null), []);
  const select = useCallback((anchor: string, head: string) => setRange({ anchor, head }), []);
  const selectAll = useCallback(() => {
    const all = live.current.blocks;
    if (all.length) setRange({ anchor: all[0].id, head: all.at(-1)!.id });
  }, []);
  const api = useMemo<BlockSelectionApi>(
    () => ({ ids, has: (id) => ids.includes(id), select, selectAll, clear }),
    [ids, select, selectAll, clear],
  );

  const selectedBlocks = useMemo(
    () => ids.map((id) => blocks.find((b) => b.id === id)).filter((b): b is Block => !!b),
    [ids, blocks],
  );
  const markdown = useMemo(
    () => blocksToMarkdown(selectedBlocks, ctx.page.numbers),
    [selectedBlocks, ctx.page.numbers],
  );

  // The keyboard goes to the hidden field while blocks are selected; the editors let go first
  // (their typing is written on blur).
  useEffect(() => {
    if (!active) return;
    const el = field.current;
    if (!el) return;
    if (document.activeElement !== el) {
      (document.activeElement as HTMLElement | null)?.blur?.();
      el.focus({ preventScroll: true });
    }
    el.select();
  }, [active, markdown]);

  // A press anywhere else on the page ends it.
  useEffect(() => {
    if (!active) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setRange(null);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [active]);

  /** The block under the pointer, or the nearest one above or below it. */
  const blockAt = (x: number, y: number): string | null => {
    const el = root.current;
    if (!el) return null;
    const hit = document.elementFromPoint?.(x, y)?.closest?.('[data-block]');
    const id = hit && el.contains(hit) ? hit.getAttribute('data-block') : null;
    if (id && live.current.blocks.some((b) => b.id === id)) return id;
    const shown = [...el.querySelectorAll<HTMLElement>('[data-block]')].filter((b) =>
      live.current.blocks.some((x) => x.id === b.dataset.block),
    );
    if (!shown.length) return null;
    const first = shown[0].getBoundingClientRect();
    if (y < first.top) return shown[0].dataset.block ?? null;
    const last = shown.at(-1)!.getBoundingClientRect();
    if (y > last.bottom) return shown.at(-1)!.dataset.block ?? null;
    return null;
  };

  const endDrag = useRef<() => void>(() => {});
  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    const handleOf = target.closest('[data-drag-handle]')?.closest('[data-block]');
    const handleId = handleOf?.getAttribute('data-block') ?? null;
    // Shift-click on a block's handle grows the range, whatever the block holds.
    if (e.shiftKey && handleId && order.includes(handleId)) {
      const from = rangeRef.current?.anchor ?? live.current.focusedBlockId;
      if (from && order.includes(from)) {
        e.preventDefault();
        setRange({ anchor: from, head: handleId });
      }
      return;
    }
    if (target.closest(OWN_POINTER)) {
      if (rangeRef.current) setRange(null);
      return;
    }
    if (target.closest(CONTROLS) && !target.closest('[data-text-block]')) {
      if (rangeRef.current) setRange(null);
      return;
    }
    const id = target.closest('[data-block]')?.getAttribute('data-block') ?? null;
    if (!id || !order.includes(id)) {
      if (rangeRef.current) setRange(null);
      return;
    }
    if (e.shiftKey) {
      // From the block the caret is in (or the selection's start) to this one.
      const from = rangeRef.current?.anchor ?? live.current.focusedBlockId;
      if (!from || !order.includes(from)) return;
      e.preventDefault();
      setRange({ anchor: from, head: id });
      return;
    }
    if (rangeRef.current) setRange(null);
    if (e.pointerType !== 'mouse') return;
    // A drag that leaves this block for another selects blocks.
    press.current = { id, selecting: false };
    const move = (ev: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!(ev.buttons & 1)) {
        endDrag.current();
        return;
      }
      const over = blockAt(ev.clientX, ev.clientY);
      if (!over || (!p.selecting && over === p.id)) return;
      if (!p.selecting) {
        p.selecting = true;
        setDragging(true);
        window.getSelection()?.removeAllRanges();
      }
      ev.preventDefault();
      setRange({ anchor: p.id, head: over });
    };
    const up = () => endDrag.current();
    endDrag.current = () => {
      press.current = null;
      setDragging(false);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };
  useEffect(() => () => endDrag.current(), []);

  // -- what the keys do --------------------------------------------------------------------------

  /** The text block nearest to index `i` going `dir`, for the caret. */
  const textNear = (i: number, dir: -1 | 1): string | null => {
    const all = live.current.blocks;
    for (let n = i; n >= 0 && n < all.length; n += dir)
      if (all[n].kind === 'text') return all[n].id;
    return null;
  };

  const edges = () => {
    const all = live.current.blocks.map((b) => b.id);
    const sel = idsRef.current;
    return { first: all.indexOf(sel[0]), last: all.indexOf(sel.at(-1)!) };
  };

  /** Deletes the selected blocks and puts `insert`'s blocks where they were, as one undo step. */
  const replace = async (
    insert: { kind: 'text' | 'divider'; props: Record<string, unknown> }[],
    caret: 'start' | 'end' = 'end',
  ) => {
    const sel = idsRef.current;
    if (!sel.length) return;
    const { first, last } = edges();
    const { run, activeTabId } = live.current;
    setRange(null);
    const out = await run((ed) =>
      ed.transaction(async (tx) => {
        // The new blocks go together right before the first selected one, by its id (P8 of the
        // 2026-11-29 audit), the index only as a fallback; their keys are planned once.
        const ids = await tx.addBlocks(insert, {
          parent: activeTabId,
          index: first,
          before: sel[0],
        });
        const lastText = insert.map((x) => x.kind).lastIndexOf('text');
        for (const id of sel) await tx.deleteBlock(id);
        return { focus: lastText >= 0 ? ids[lastText] : null };
      }),
    );
    if (!out) return;
    if (out.focus) {
      requestFocus(out.focus, caret);
      return;
    }
    // Nothing put in their place: the caret ends the text above, or starts the text below.
    const above = textNear(first - 1, -1);
    const below = above ? null : textNear(last + 1, 1);
    if (above) requestFocus(above, 'end');
    else if (below) requestFocus(below, 'start');
  };

  const edit = (patches: [string, Record<string, unknown>][]) => {
    if (!patches.length) return;
    void live.current.run((ed) =>
      ed.transaction(async (tx) => {
        for (const [id, patch] of patches) await tx.updateBlock(id, patch);
      }),
    );
  };

  const nest = (out: boolean) => {
    const all = live.current.blocks;
    const { first } = edges();
    const above = all[first - 1];
    const room =
      above?.kind === 'text' && LIST_STYLES.has(above.props.style as string)
        ? indentOf(above.props) + 1
        : 0;
    const items = selectedBlocks.filter(
      (b) => b.kind === 'text' && LIST_STYLES.has(b.props.style as string),
    );
    if (!out && items.length && indentOf(items[0].props) + 1 > room) return;
    edit(
      items.flatMap((b): [string, Record<string, unknown>][] => {
        const now = indentOf(b.props);
        const next = out ? Math.max(0, now - 1) : Math.min(MAX_INDENT, now + 1);
        return next === now ? [] : [[b.id, { indent: next || null }]];
      }),
    );
  };

  const mark = (type: string) => {
    const texts = selectedBlocks.filter((b) => b.kind === 'text');
    const docs = toggleMark(
      texts.map((b) => b.props.doc),
      type,
    );
    edit(texts.map((b, n) => [b.id, { doc: docs[n] }]));
  };

  const caretTo = (where: 'first' | 'last') => {
    const { first, last } = edges();
    setRange(null);
    const id = where === 'first' ? textNear(first, 1) : textNear(last, -1);
    if (id) requestFocus(id, where === 'first' ? 'start' : 'end');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const r = rangeRef.current;
    if (!r) return;
    // Copy, cut and paste are the browser's own (onCopy, onCut, onPaste below).
    if (mod && (k === 'c' || k === 'x' || k === 'v')) return;
    e.preventDefault();
    e.stopPropagation();
    if (mod && k === 'a') return selectAll();
    if (mod && (k === 'z' || k === 'y')) {
      setRange(null);
      void live.current.run((ed) => (k === 'y' || e.shiftKey ? ed.redo() : ed.undo()));
      return;
    }
    if (mod && k === 'b') return mark('bold');
    if (mod && k === 'i') return mark('italic');
    if (k === 'Backspace' || k === 'Delete') return void replace([]);
    if (k === 'Tab') return nest(e.shiftKey);
    if (k === 'Escape') {
      setRange(null);
      field.current?.blur();
      return;
    }
    if ((k === 'ArrowUp' || k === 'ArrowDown') && e.shiftKey) {
      const all = live.current.blocks.map((b) => b.id);
      const h = all.indexOf(r.head) + (k === 'ArrowUp' ? -1 : 1);
      if (h >= 0 && h < all.length) setRange({ anchor: r.anchor, head: all[h] });
      return;
    }
    if (k === 'ArrowUp' || k === 'ArrowLeft') return caretTo('first');
    if (k === 'ArrowDown' || k === 'ArrowRight' || k === 'Enter') return caretTo('last');
    if (!mod && !e.altKey && e.key.length === 1) {
      void replace([{ kind: 'text', props: { doc: textDoc(e.key) } }]);
    }
  };

  const onCopy = (e: React.ClipboardEvent) => {
    if (!rangeRef.current) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', markdown);
    e.clipboardData.setData('text/html', blocksToHtml(selectedBlocks));
  };

  const onCut = (e: React.ClipboardEvent) => {
    if (!rangeRef.current) return;
    onCopy(e);
    void replace([]);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (!rangeRef.current) return;
    e.preventDefault();
    const pasted = clipboardBlocks({
      text: e.clipboardData.getData('text/plain'),
      html: e.clipboardData.getData('text/html'),
    });
    if (!pasted.length) return;
    if (pasted.length > MAX_PASTE_BLOCKS) {
      notify(
        t('page.paste.truncated', {
          max: MAX_PASTE_BLOCKS.toLocaleString(),
          count: pasted.length - MAX_PASTE_BLOCKS,
        }),
      );
    }
    void replace(
      pasted
        .slice(0, MAX_PASTE_BLOCKS)
        .map((x) =>
          x.kind === 'divider'
            ? { kind: 'divider', props: {} }
            : { kind: 'text', props: newBlockProps(x) },
        ),
    );
  };

  const fieldNode = (
    <textarea
      ref={field}
      data-block-selection=""
      className="sr-only"
      tabIndex={-1}
      aria-label={t('page.selection.blocks', { count: ids.length })}
      value={active ? markdown : ''}
      onChange={() => {}}
      onKeyDown={onKeyDown}
      onCopy={onCopy}
      onCut={onCut}
      onPaste={onPaste}
    />
  );

  return {
    api,
    rootProps: {
      ref: (el) => {
        root.current = el;
      },
      onPointerDownCapture,
      ...(dragging ? { 'data-selecting': '' as const } : {}),
    },
    field: fieldNode,
  };
}

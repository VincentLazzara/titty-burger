// The editor inside a page's text block (WP-10.15, ADR-0013 §3 "Text (Tiptap, one editor per
// block)"; the user, 2026-11-07: "a Notion editor inside it"; Craft's text). It edits the block's
// one paragraph and writes it as `props.doc` 400 ms after the typing stops (and at once on blur),
// as one undo step per burst. A doc that changes elsewhere (another browser, undo) shows unless
// the user has typed since the last write. The page's keys:
//   Enter        splits the block (a list item continues its list; an empty one moves out a level,
//                then leaves it); at the start of a block it opens a line above
//   Backspace    at the start: an empty block goes, a nested item moves out a level, a styled
//                block becomes text, text joins the block above
//   Tab ⇧Tab     a list item nests one level deeper (under the item above) or less deep; Tab never
//                leaves a line (the letters typed next went nowhere, AU-5)
//   Esc          closes the slash menu, else leaves the text for the block's own controls
//   Delete       at the end: the text block below joins this one
//   ↑ ↓ ← →      at the edges move into the block above or below, at the same x
//   ⇧↑ ⇧↓ ⌘A⌘A  at the edges select whole blocks (BlockSelection.tsx), as a drag across blocks does
//   ⌘Z ⇧⌘Z       the page's undo and redo
//   ⌘K           a link
//   / and # - 1. [] > ! ---   the slash menu and the Markdown shortcuts (markdown.ts)
// A selection shows the floating format toolbar. A paste keeps its structure (paste.ts): its
// headings, list items, quotes and code become blocks after this one, in order, with their marks.
import { EditorContent, useEditor } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  docLength,
  joinDocs,
  PageEditError,
  type NewBlock,
  type PageEditor,
} from '@/core/page/editor';
import type { Block } from '@/core/page/model';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { pageCollections } from '../add/blockItems';
import { usePage } from '../context';
import { EMPTY_DOC, insertPreset, type TextStyle } from '../inspector/inserts';
import { indentOf, LEAVE_ON_EMPTY_ENTER, LIST_STYLES, MAX_INDENT, stylePatch } from './actions';
import {
  cleanDoc,
  editorContent,
  sameDoc,
  sliceDoc,
  storedDoc,
  textDoc,
  textExtensions,
  type BlockKeyHandlers,
} from './extensions';
import { watchTyping } from './typing_rescue';
import {
  KEY,
  neighborText,
  onFocusRequest,
  requestFocus,
  type FocusAt,
  type FocusRequest,
  type PasteData,
} from './focus';
import { useBlockSelection } from './BlockSelection';
import { FormatToolbar } from './FormatToolbar';
import { type Shortcut } from './markdown';
import { clipboardBlocks, isPlainLine, MAX_PASTE_BLOCKS, type PastedBlock } from './paste';
import {
  filterSlash,
  openNames,
  optionId,
  SlashMenu,
  slashItems,
  type CaretBox,
  type SlashItem,
} from './SlashMenu';

/** How long typing rests before the block's doc is written. */
export const SAVE_DELAY_MS = 400;
/** A doc this block wrote comes back from the database within this time: not someone else's. */
const ECHO_MS = 2_000;
/** After a failed write the typing is written again after these waits, then on the next change. */
export const RETRY_MS: readonly number[] = [1_000, 3_000, 10_000, 30_000];

const isGone = (e: unknown) => e instanceof PageEditError && e.code === 'not_found';
const isTooLarge = (e: unknown) => e instanceof PageEditError && e.code === 'too_large';

/** New blocks' props without the keys a style patch removes (null means "no key"). */
function newProps(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null));
}

const NOT_SEEN = Symbol('not seen');

/** The keys held while a merge, split or replace is on its way. */
const HELD_KEYS: ReadonlySet<string> = new Set(['Enter', 'Backspace', 'Delete', 'Tab']);

/** Where keys typed during a merge, a split or a replace go once it lands. */
type Landing = { id: string; at: FocusAt } | null;

/** The keys typed (KEY characters for the others) and the pastes made while an edit lands. */
type Hold = { typed: string; pastes: PasteData[] };

interface SlashState {
  /** Where the "/" is. */
  from: number;
  query: string;
  active: number;
}

export interface RichTextProps {
  block: Block;
  style: TextStyle;
  /** The block's index in its container and the container (null: the page body). */
  index: number;
  parent: string | null;
  className?: string;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function RichText({ block, style, index, parent, className }: RichTextProps) {
  const ctx = usePage();
  const blockSelection = useBlockSelection();
  const { library, notify } = useApp();
  const live = useRef({ ctx, block, style, index, parent });
  live.current = { ctx, block, style, index, parent };
  const handlers = useRef<BlockKeyHandlers | null>(null);
  const extensions = useMemo(() => textExtensions(handlers), []);
  // Typing not yet written, the docs written lately (their echoes are ignored), writes running.
  const save = useRef({ timer: 0 as ReturnType<typeof setTimeout> | 0, dirty: false });
  const sent = useRef<{ doc: unknown; at: number }[]>([]);
  const inflight = useRef(0);
  // Bumped when the last write ends, so a doc that arrived meanwhile is looked at again.
  const [settled, settle] = useReducer((n: number) => n + 1, 0);
  // The block's doc as the first running write found it: until a newer one arrives, it is stale.
  const base = useRef<{ doc: unknown; at: number } | null>(null);
  const begin = useCallback(() => {
    if (inflight.current === 0)
      base.current = { doc: live.current.block.props.doc, at: Date.now() };
    inflight.current += 1;
  }, []);
  const landed = useCallback(() => {
    inflight.current -= 1;
    if (inflight.current === 0) settle();
  }, []);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const closeSlash = () => {
    slashRef.current = null;
    setSlash(null);
  };
  const [caret, setCaret] = useState<CaretBox | null>(null);
  const [linkAsk, setLinkAsk] = useState(0);
  // While a merge, split, replace or paste is on its way the block may go: keys typed meanwhile
  // wait here (Enter, Backspace, Delete and Tab as KEY characters, a paste as KEY.paste with its
  // clipboard) and are typed where the caret lands. Other keys with ⌘, Ctrl or Alt are dropped.
  // AU-5 (audit, 2026-11-29): Enter then Tab typed fast lost the Tab, and Enter then ⌘V the paste.
  const moving = useRef<Hold | null>(null);
  const alive = useRef(true);
  const retries = useRef(0);

  const editor = useEditor(
    {
      extensions,
      content: editorContent(block.props.doc),
      injectCSS: false,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: 'page-rich',
          role: 'textbox',
          'aria-multiline': 'true',
          'data-text-editor': block.id,
        },
        handleKeyDown: (_view, event) => {
          const hold = moving.current;
          if (!hold || !HELD_KEYS.has(event.key)) return false;
          if (!(event.metaKey || event.ctrlKey || event.altKey)) {
            if (event.key === 'Enter') hold.typed += event.shiftKey ? KEY.shiftEnter : KEY.enter;
            else if (event.key === 'Backspace') hold.typed += KEY.backspace;
            else if (event.key === 'Delete') hold.typed += KEY.delete;
            else if (event.key === 'Tab') hold.typed += event.shiftKey ? KEY.shiftTab : KEY.tab;
          }
          return true;
        },
        handleKeyPress: (_view, event) => {
          const hold = moving.current;
          if (!hold || event.metaKey || event.ctrlKey || event.key.length !== 1) return false;
          hold.typed += event.key;
          return true;
        },
        handleTextInput: (_view, _from, _to, text) => {
          const hold = moving.current;
          if (!hold) return false;
          hold.typed += text;
          return true;
        },
        handlePaste: (_view, event) => {
          const hold = moving.current;
          if (!hold) return false;
          const data = event.clipboardData;
          hold.typed += KEY.paste;
          hold.pastes.push({
            text: data?.getData('text/plain') ?? '',
            html: data?.getData('text/html') ?? '',
          });
          return true;
        },
        handleClick: (view, pos, event) => {
          if (!(event.metaKey || event.ctrlKey)) return false;
          const link = view.state.doc
            .resolve(pos)
            .marks()
            .find((m) => m.type.name === 'link');
          const href = link?.attrs.href;
          if (typeof href !== 'string') return false;
          window.open(href, '_blank', 'noopener,noreferrer');
          return true;
        },
      },
      onUpdate: ({ transaction }) => {
        if (transaction.getMeta('pageRemote')) return;
        changed();
      },
      onSelectionUpdate: () => followSlash(),
      onBlur: ({ event }) => {
        flush();
        // Picking from the slash menu keeps the focus; anything else closes it.
        const to = event.relatedTarget as Element | null;
        if (!to?.closest?.('.page-slash')) closeSlash();
        // A selection left behind stays drawn (the Selection extension): only the toolbar and
        // the inspector's panel (the Format panel), which act on it, keep it. The page root also
        // has data-inspector while the inspector is open, so that attribute is not enough.
        if (!to?.closest?.('[data-format-toolbar], [data-inspector-panel]')) collapse();
      },
    },
    [],
  );

  /** Drops the selection to a caret where it ends. */
  const collapse = useCallback(() => {
    if (editor.isDestroyed || editor.state.selection.empty) return;
    editor.commands.setTextSelection(editor.state.selection.head);
  }, [editor]);

  // Another block took over: a selection kept for the Format panel goes.
  const { focusedBlockId } = ctx;
  useEffect(() => {
    if (focusedBlockId !== block.id && !editor.isFocused) collapse();
  }, [focusedBlockId, block.id, editor, collapse]);

  // -- saving -------------------------------------------------------------------------------------

  /**
   * Runs an edit that carries `typed`, the block's typing taken from the save timer. When it
   * fails (the toast says so) that typing is marked unsaved again and written after a wait; a
   * block already gone as it unmounts is not written, and says nothing.
   */
  const carry = useCallback(
    <T,>(typed: unknown, edit: (ed: PageEditor) => Promise<T>) => {
      let failure: unknown = null;
      return live.current.ctx
        .run(async (ed) => {
          try {
            return { value: await edit(ed) };
          } catch (e) {
            failure = e;
            if (!alive.current && isGone(e)) return undefined;
            throw e;
          }
        })
        .then((out) => {
          if (out) {
            if (typed !== null) retries.current = 0;
            return out.value;
          }
          if (typed !== null && !isGone(failure) && !isTooLarge(failure)) retryLater();
          return undefined;
        });
    },
    // retryLater reads only refs and the editor, which stay the same.
    [],
  );

  const write = useCallback(
    (patch: Record<string, unknown>, coalesce = false) => {
      const id = live.current.block.id;
      if ('doc' in patch) {
        sent.current = [...sent.current.slice(-7), { doc: patch.doc, at: Date.now() }];
      }
      begin();
      return carry('doc' in patch ? patch.doc : null, (ed) =>
        ed.updateBlock(id, patch, coalesce ? { coalesce: true } : {}),
      ).finally(landed);
    },
    [begin, carry, landed],
  );

  /** The typed doc not yet written, which the caller writes now; null when there is none. */
  const takePending = useCallback(() => {
    const s = save.current;
    if (s.timer) clearTimeout(s.timer);
    s.timer = 0;
    if (!s.dirty || editor.isDestroyed) return null;
    s.dirty = false;
    const doc = storedDoc(editor.state.doc);
    sent.current = [...sent.current.slice(-7), { doc, at: Date.now() }];
    return doc;
  }, [editor]);

  const flush = useCallback(() => {
    const s = save.current;
    if (s.timer) clearTimeout(s.timer);
    s.timer = 0;
    if (!s.dirty || editor.isDestroyed) return;
    s.dirty = false;
    void write({ doc: storedDoc(editor.state.doc) }, true);
  }, [editor, write]);

  /** A write of the typing failed: it is unsaved again and is written after a wait. */
  function retryLater() {
    const s = save.current;
    if (!alive.current || editor.isDestroyed) return;
    // Newer typing is on its way and carries this text.
    if (s.dirty) return;
    s.dirty = true;
    // After the last wait it stays unsaved until the next change, blur or page hide.
    const wait = RETRY_MS[retries.current];
    if (wait === undefined) return;
    retries.current += 1;
    s.timer = setTimeout(flush, wait);
  }

  const changed = () => {
    const s = save.current;
    s.dirty = true;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(flush, SAVE_DELAY_MS);
    followSlash();
  };

  // A page closed or hidden while typing still writes. Firefox drops an IndexedDB write started as
  // the page goes, though, so the typing not stored yet is also kept in localStorage at once, with
  // the docs it was typed on, and the next load takes it back (typing_rescue; round 2 review,
  // 2026-11-29: the last words typed before a reload were lost).
  useEffect(
    () =>
      watchTyping(() => {
        if (editor.isDestroyed || (!save.current.dirty && inflight.current === 0)) return null;
        const { block } = live.current;
        return {
          kind: 'text',
          block: block.id,
          doc: storedDoc(editor.state.doc),
          from: [
            block.props.doc,
            ...(base.current ? [base.current.doc] : []),
            ...sent.current.map((s) => s.doc),
          ],
        };
      }),
    [editor],
  );
  useEffect(() => {
    // Set again on every run: StrictMode (and a new `flush`) runs the cleanup below first.
    alive.current = true;
    const away = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', away);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', away);
      alive.current = false;
      flush();
    };
  }, [flush]);

  /** Shows `doc` in the editor without writing it, keeping the caret where it can stay. */
  const show = useCallback(
    (doc: unknown) => {
      if (editor.isDestroyed) return;
      const { from, to } = editor.state.selection;
      editor
        .chain()
        .command(({ tr }) => {
          tr.setMeta('pageRemote', true).setMeta('addToHistory', false);
          return true;
        })
        .setContent(editorContent(doc), { emitUpdate: false })
        .run();
      if (editor.isFocused) {
        const end = editor.state.doc.content.size - 1;
        editor.commands.setTextSelection({
          from: Math.max(1, Math.min(from, end)),
          to: Math.max(1, Math.min(to, end)),
        });
      }
    },
    [editor],
  );

  // A doc from elsewhere shows, unless it is this block's own write coming back or the user typed
  // since the last write (that typing is written next and wins). Writes come back in order, so
  // once a later write is back, an earlier doc arriving is not an echo but a change (the page's
  // undo, for one) and shows.
  const remote = block.props.doc;
  // The doc last looked at, and whether it was this block's own write coming back.
  const seen = useRef<{ doc: unknown; echo: boolean }>({ doc: NOT_SEEN, echo: false });
  useEffect(() => {
    if (editor.isDestroyed) return;
    const now = Date.now();
    if (seen.current.doc !== remote) {
      const recent = sent.current.filter((s) => now - s.at < ECHO_MS);
      let i = recent.length - 1;
      while (i >= 0 && !sameDoc(recent[i].doc, remote)) i -= 1;
      sent.current = recent.slice(i + 1);
      seen.current = { doc: remote, echo: i >= 0 };
    }
    if (save.current.dirty || inflight.current > 0) return;
    if (sameDoc(remote, storedDoc(editor.state.doc))) return;
    if (seen.current.echo) return;
    if (base.current && base.current.doc === remote && now - base.current.at < ECHO_MS) return;
    show(remote);
  }, [remote, editor, show, settled]);

  // -- registering, focus, the placeholder -------------------------------------------------------

  const { registerTextEditor } = ctx;
  useEffect(() => {
    registerTextEditor(block.id, editor);
    return () => registerTextEditor(block.id, null);
  }, [registerTextEditor, block.id, editor]);

  useEffect(
    () =>
      onFocusRequest(block.id, (req: FocusRequest) => {
        if (editor.isDestroyed) return;
        const size = editor.state.doc.content.size;
        const end = size - 1;
        let pos = 1;
        const at = req.at;
        if (at === 'end') pos = end;
        else if (typeof at === 'number') pos = Math.max(1, Math.min(1 + at, end));
        else if (typeof at === 'object') {
          pos = at.edge === 'first' ? 1 : end;
          try {
            const box = editor.view.dom.getBoundingClientRect();
            const y = at.edge === 'first' ? box.top + 6 : box.bottom - 6;
            const hit = editor.view.posAtCoords({ left: at.x, top: y });
            if (hit) pos = Math.max(1, Math.min(hit.pos, end));
          } catch {
            // No layout (tests): the edge.
          }
        }
        editor.chain().focus().setTextSelection(pos).run();
        if (req.type) typeText(req.type, req.pastes ?? []);
      }),
    [editor, block.id],
  );

  const { fresh, clearFresh } = ctx;
  useEffect(() => {
    if (fresh !== block.id) return;
    clearFresh();
    requestFocus(block.id, 'start');
  }, [fresh, clearFresh, block.id]);

  // The placeholder and the label follow the style.
  useEffect(() => {
    if (editor.isDestroyed) return;
    editor.view.dom.setAttribute(
      'aria-label',
      t('page.text.editor', { style: t(`page.text.${style}`) }),
    );
    editor.view.dispatch(
      editor.state.tr.setMeta('pageStyle', style).setMeta('addToHistory', false),
    );
  }, [editor, style]);

  // -- helpers -----------------------------------------------------------------------------------

  /** Types `text` as keys pressed here; the KEY characters are those keys, KEY.paste `pastes`. */
  function typeText(text: string, pastes: PasteData[] = []) {
    const view = editor.view;
    const queue = [...pastes];
    for (const ch of text) {
      if (editor.isDestroyed) return;
      // A key replayed here may start a merge or split: what follows waits for it.
      const hold = moving.current;
      if (hold) {
        hold.typed += ch;
        if (ch === KEY.paste) hold.pastes.push(queue.shift() ?? { text: '', html: '' });
        continue;
      }
      const h = handlers.current;
      if (ch === KEY.paste) {
        const data = queue.shift();
        if (data && !h?.paste(data) && data.text) {
          editor.chain().insertContentAt(view.state.selection, data.text).run();
        }
        continue;
      }
      if (ch === KEY.tab || ch === KEY.shiftTab) {
        h?.tab(ch === KEY.shiftTab);
        continue;
      }
      if (ch === KEY.enter) {
        h?.enter();
        continue;
      }
      if (ch === KEY.shiftEnter) {
        editor.commands.setHardBreak();
        continue;
      }
      if (ch === KEY.backspace || ch === KEY.delete) {
        const back = ch === KEY.backspace;
        if (back ? h?.backspace() : h?.deleteForward()) continue;
        const { from, to, empty } = view.state.selection;
        const [a, b] = !empty ? [from, to] : back ? [from - 1, from] : [from, from + 1];
        if (a >= 1 && b <= view.state.doc.content.size - 1 && a < b)
          view.dispatch(view.state.tr.delete(a, b));
        continue;
      }
      const { from, to } = view.state.selection;
      const handled = view.someProp('handleTextInput', (f) =>
        f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
    }
  }

  function caretBox(pos: number): CaretBox | null {
    try {
      const c = editor.view.coordsAtPos(pos);
      return { left: c.left, top: c.top, bottom: c.bottom };
    } catch {
      return null;
    }
  }

  /** Where the slash menu is after a change: its query, or closed when the caret left it. */
  function followSlash() {
    const s = slashRef.current;
    if (!s || editor.isDestroyed) return;
    const { selection, doc } = editor.state;
    const ok =
      selection.empty &&
      selection.from > s.from &&
      s.from < doc.content.size &&
      doc.textBetween(s.from, s.from + 1) === '/';
    const query = ok ? doc.textBetween(s.from + 1, selection.from, ' ', ' ') : '';
    if (!ok || query.length > 32 || /\s\s|^\s/.test(query)) {
      closeSlash();
      return;
    }
    // A space after a query that finds nothing means it was text, not a command.
    if (/\s$/.test(query) && filterSlash(items(), query).length === 0) {
      closeSlash();
      return;
    }
    if (query !== s.query) {
      const next = { ...s, query, active: 0 };
      slashRef.current = next;
      setSlash(next);
    }
    setCaret(caretBox(s.from));
  }

  const { collectionId } = ctx;
  const allItems = useMemo(() => {
    const { subs, below } = pageCollections(library.index, collectionId);
    return slashItems(subs, below);
  }, [library.index, collectionId]);
  const items = () => allItems;
  const shown = slash ? filterSlash(allItems, slash.query) : [];
  /** The menu's items as of now; keys replayed in one go run before the next render. */
  const listed = () => {
    const s = slashRef.current;
    return s ? filterSlash(allItems, s.query) : [];
  };
  const slashActive = slash ? Math.min(slash.active, Math.max(0, shown.length - 1)) : 0;
  const listId = `page-slash-${block.id}`;
  const menuOpen = slash !== null && caret !== null;
  const activeId = menuOpen && shown[slashActive] ? optionId(listId, shown[slashActive]) : null;

  // The editor keeps the focus while the menu is open: it says which list it drives and which
  // item is active, so a screen reader follows the arrows.
  useEffect(() => {
    if (editor.isDestroyed) return;
    const dom = editor.view.dom;
    const set = (name: string, value: string | null) =>
      value === null ? dom.removeAttribute(name) : dom.setAttribute(name, value);
    set('aria-expanded', menuOpen ? 'true' : null);
    set('aria-controls', menuOpen ? listId : null);
    set('aria-autocomplete', menuOpen ? 'list' : null);
    set('aria-activedescendant', activeId);
  }, [editor, menuOpen, listId, activeId]);

  /** The stored doc with the slash command typed so far removed. */
  function withoutSlash(s: SlashState) {
    const end = editor.state.selection.from;
    editor
      .chain()
      .command(({ tr }) => {
        tr.delete(s.from, Math.max(s.from + 1, end));
        return true;
      })
      .run();
  }

  /**
   * A place right before or after a block of this container (this one by default): the editor
   * goes by the neighbour's id, the index drawn is only its fallback (P8 of the 2026-11-29 audit:
   * an index counted in the list drawn landed elsewhere in the list stored).
   */
  const near = (where: 'before' | 'after', id = live.current.block.id) => ({
    parent: live.current.parent,
    index: live.current.index + (where === 'after' ? 1 : 0),
    [where]: id,
  });

  function pick(item: SlashItem) {
    const s = slashRef.current;
    if (!s) return;
    // "Subcollection ›" and "Card ›" list their names; the menu stays open (a1-catalog).
    if (item.action.type === 'open') return openNames(editor, s.from, item);
    closeSlash();
    withoutSlash(s);
    const { ctx: c, block: b } = live.current;
    const pending = takePending();
    const doc = pending ?? storedDoc(editor.state.doc);
    const action = item.action;
    if (action.type === 'style') {
      void write({ doc, ...stylePatch(action.style, b.props) });
      return;
    }
    if (action.type === 'color') {
      void write({ doc, color: action.hex });
      return;
    }
    const preset = insertPreset(action.preset);
    if (!preset) return;
    if (preset.kind === 'tab') {
      void write({ doc });
      void c.insert('tab');
      return;
    }
    const typed = pending;
    const empty = editor.state.doc.content.size <= 2;
    const props = { ...structuredClone(preset.props), ...(action.props ?? {}) };
    if (preset.kind === 'divider') {
      // A divider goes above an empty line (as "---" does) or after the text; the caret stays.
      void carry(typed, (ed) =>
        ed.transaction(async (tx) => {
          await tx.updateBlock(b.id, { doc });
          await tx.addBlock('divider', props, near(empty ? 'before' : 'after'));
        }),
      );
      return;
    }
    // An empty line goes: what is typed before it does is not written into it.
    holdKeys(
      carry(empty ? null : typed, (ed) =>
        ed.transaction(async (tx) => {
          if (!empty) await tx.updateBlock(b.id, { doc });
          const id = await tx.addBlock(preset.kind, props, near(empty ? 'before' : 'after'));
          if (empty) await tx.deleteBlock(b.id);
          return id;
        }),
      ),
      async (id) => {
        if (!id) return null;
        c.markFresh(id);
        c.setFocusedBlockId(id);
        if (empty) await c.whenPage((p) => !p.byId.has(b.id));
        return null;
      },
    );
  }

  function applyShortcut(sc: Shortcut) {
    const { block: b } = live.current;
    const typed = takePending();
    const doc = typed ?? storedDoc(editor.state.doc);
    if (sc.kind === 'style') {
      void write({ doc, ...stylePatch(sc.style, b.props, sc.checked) });
      return;
    }
    // A divider goes above; the caret stays in this block.
    void carry(typed, (ed) =>
      ed.transaction(async (tx) => {
        await tx.updateBlock(b.id, { doc });
        await tx.addBlock('divider', {}, near('before'));
      }),
    );
  }

  /** A doc as the editor stores it (its marks in the schema's order), so its echo is known. */
  function normal(doc: unknown) {
    try {
      return storedDoc(editor.schema.nodeFromJSON(cleanDoc(doc)));
    } catch {
      return cleanDoc(doc);
    }
  }

  /**
   * A paste (E1, E2, 2026-11-29): one plain line goes in as the editor pastes it; anything else
   * goes through paste.ts. One block's worth goes in at the selection with its marks; more
   * becomes blocks after this one in one undo step: this block keeps the text before the
   * selection and the first pasted line, the last pasted line takes the text after it. Into an
   * empty line the first pasted line brings its own style (a heading never joins the list it
   * heads); into an empty list item, lines without structure become items of that list.
   */
  function paste(data: { text: string; html: string }): boolean {
    const { state } = editor;
    // A web address pasted over a selection makes it a link (the link mark's own paste).
    if (!state.selection.empty && /^\s*https?:\/\/\S+\s*$/.test(data.text)) return false;
    let blocks: PastedBlock[] = clipboardBlocks(data);
    if (!blocks.length || isPlainLine(blocks)) return false;
    if (blocks.length > MAX_PASTE_BLOCKS) {
      notify(
        t('page.paste.truncated', {
          max: MAX_PASTE_BLOCKS.toLocaleString(),
          count: blocks.length - MAX_PASTE_BLOCKS,
        }),
      );
      blocks = blocks.slice(0, MAX_PASTE_BLOCKS);
    }
    const { block: b, style: st } = live.current;
    const paragraph = state.doc.firstChild;
    if (!paragraph) return false;
    const blank = paragraph.content.size === 0;
    const base = indentOf(b.props);
    if (LIST_STYLES.has(st)) {
      const plain = blocks.every((x) => x.kind === 'text' && x.style === 'body');
      blocks = blocks.map((x) => {
        if (x.kind !== 'text') return x;
        if (plain) {
          return { ...x, style: st, checked: st === 'todo' ? false : undefined, indent: base };
        }
        if (!LIST_STYLES.has(x.style)) return x;
        return { ...x, indent: Math.min(MAX_INDENT, (x.indent ?? 0) + base) };
      });
    }
    // Text joined to what is around the caret keeps the space at its edge ("Pan" + "ic\n...the "
    // + "try"): reading the paste trims each line's edges.
    const edge = (x: PastedBlock, at: 'start' | 'end'): PastedBlock => {
      if (x.kind !== 'text') return x;
      const space = at === 'start' ? /^[^\S\r\n]/.test(data.text) : /[^\S\r\n]$/.test(data.text);
      if (!space) return x;
      const pad = textDoc(' ');
      return {
        ...x,
        doc: at === 'start' ? joinDocs(pad, x.doc) : joinDocs(x.doc, pad),
      } as PastedBlock;
    };
    if (state.selection.$from.parentOffset > 0)
      blocks = [edge(blocks[0], 'start'), ...blocks.slice(1)];
    if (state.selection.$to.parentOffset < paragraph.content.size) {
      const last = blocks.findLastIndex((x) => x.kind === 'text');
      if (last >= 0) blocks = blocks.map((x, n) => (n === last ? edge(x, 'end') : x));
    }
    const [first, ...rest] = blocks;
    const propsOf = (
      x: Extract<PastedBlock, { kind: 'text' }>,
      current: Record<string, unknown>,
    ) => ({
      ...stylePatch(x.style, current, x.checked),
      indent: LIST_STYLES.has(x.style) && x.indent ? x.indent : null,
    });
    const { from, to } = state.selection;
    if (blocks.length === 1 && first.kind === 'text') {
      const inline = normal(first.doc).content ?? [];
      if (!blank || (first.style === 'body' && !first.indent) || first.style === st) {
        editor.chain().insertContentAt({ from, to }, inline).run();
        return true;
      }
      // One styled line into an empty line: the line takes its style and text.
      const doc = normal(first.doc);
      takePending();
      show(doc);
      void write({ doc, ...propsOf(first, b.props) });
      if (!editor.isDestroyed) editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      return true;
    }
    const before = sliceDoc(state.doc, 0, state.selection.$from.parentOffset);
    const after = sliceDoc(state.doc, state.selection.$to.parentOffset);
    const head: Record<string, unknown> = {};
    if (first.kind === 'text') {
      head.doc = normal(joinDocs(before, first.doc));
      if (blank) Object.assign(head, propsOf(first, b.props));
    } else {
      head.doc = before;
    }
    const whole = storedDoc(state.doc);
    const typed = takePending();
    show(head.doc);
    const lastText = [...rest].reverse().find((x) => x.kind === 'text');
    let caretOffset = 0;
    const { ctx: c } = live.current;
    // Keys typed while the paste saves are typed after it, where the caret lands.
    holdKeys(
      carry(typed, (ed) =>
        ed.transaction(async (tx) => {
          await tx.updateBlock(b.id, head);
          // The pasted blocks go together right after this one (by id), in one go: their keys
          // are planned once, so they stay together and in order whatever the page drawn shows
          // (E1), and a long paste does not plan the container once per line.
          const items: NewBlock[] = [];
          let focusAt = -1;
          if (first.kind === 'divider') items.push({ kind: 'divider', props: {} });
          for (const x of rest) {
            if (x.kind === 'divider') {
              items.push({ kind: 'divider', props: {} });
              continue;
            }
            const docOf = normal(x === lastText ? joinDocs(x.doc, after) : x.doc);
            items.push({ kind: 'text', props: { doc: docOf, ...newProps(propsOf(x, {})) } });
            if (x === lastText) {
              focusAt = items.length - 1;
              caretOffset = docLength(x.doc);
            }
          }
          if (!lastText && docLength(after) > 0) {
            items.push({ kind: 'text', props: { doc: after } });
            focusAt = items.length - 1;
          }
          const ids = await tx.addBlocks(items, near('after'));
          return focusAt >= 0 ? ids[focusAt] : null;
        }),
      ),
      async (id): Promise<Landing> => {
        // Not pasted: the block shows its text as it was.
        if (id === undefined) {
          show(whole);
          return null;
        }
        if (!id) return null;
        await c.whenPage((p) => p.byId.has(id));
        return { id, at: caretOffset };
      },
    );
    return true;
  }

  /** Writes what is typed and runs `fn` after it, as one step when there was typing. */
  function afterTyping<T>(
    fn: (tx: Parameters<Parameters<typeof ctx.editor.transaction>[0]>[0]) => Promise<T>,
  ) {
    const { block: b } = live.current;
    const doc = takePending();
    return carry(doc, (ed) =>
      ed.transaction(async (tx) => {
        if (doc) await tx.updateBlock(b.id, { doc });
        return fn(tx);
      }),
    );
  }

  /**
   * Holds the keys typed until `work` lands, then types them where `land` puts the caret, or
   * back in this block when it puts it nowhere (and drops them when this block is gone).
   */
  function holdKeys<T>(work: Promise<T>, land: (out: T) => Promise<Landing> | Landing) {
    const hold: Hold = { typed: '', pastes: [] };
    moving.current = hold;
    const release = (to: Landing) => {
      if (moving.current === hold) moving.current = null;
      const { typed, pastes } = hold;
      if (to) requestFocus(to.id, to.at, typed || undefined, pastes);
      else if (typed && alive.current && !editor.isDestroyed) typeText(typed, pastes);
    };
    void work.then(land).then(release, () => release(null));
  }

  // -- keys --------------------------------------------------------------------------------------

  handlers.current = {
    enter() {
      if (editor.view.composing) return false;
      const s = slashRef.current;
      if (s) {
        const item = listed()[s.active];
        if (item) {
          pick(item);
          return true;
        }
        closeSlash();
      }
      const { block: b, style: st, ctx: c } = live.current;
      const { state } = editor;
      const paragraph = state.doc.firstChild;
      if (!paragraph) return false;
      const size = paragraph.content.size;
      const { $from, $to } = state.selection;
      if (size === 0 && LEAVE_ON_EMPTY_ENTER.has(st)) {
        // An empty nested item moves out a level; at the top it leaves the list.
        const indent = indentOf(b.props);
        void write(
          indent > 0
            ? { indent: indent > 1 ? indent - 1 : null }
            : { style: null, checked: null, indent: null },
        );
        return true;
      }
      if (size > 0 && $from.parentOffset === 0 && $to.parentOffset === 0) {
        // A line above; the caret stays with the text.
        const props: Record<string, unknown> = { doc: EMPTY_DOC };
        if (LIST_STYLES.has(st)) Object.assign(props, newProps(stylePatch(st, {}, false)));
        void c.run((ed) => ed.addBlock('text', props, near('before')));
        return true;
      }
      const before = sliceDoc(state.doc, 0, $from.parentOffset);
      const after = sliceDoc(state.doc, $to.parentOffset);
      const whole = storedDoc(state.doc);
      const caretAt = $from.pos;
      const typed = takePending();
      sent.current = [...sent.current.slice(-7), { doc: before, at: Date.now() }];
      show(before);
      begin();
      holdKeys(
        carry(typed, (ed) => ed.splitText(b.id, before, after)).finally(landed),
        async (id) => {
          if (!id) {
            // Not split: the text after the caret is back, and so is the caret.
            show(whole);
            if (!editor.isDestroyed) editor.commands.setTextSelection(caretAt);
            return null;
          }
          await c.whenPage((p) => p.byId.has(id));
          return { id, at: 'start' };
        },
      );
      return true;
    },

    backspace() {
      const s = slashRef.current;
      if (s && editor.state.selection.from === s.from + 1) closeSlash();
      const { state } = editor;
      const { selection } = state;
      if (!selection.empty || selection.$from.parentOffset > 0) return false;
      const { block: b, ctx: c, index: i } = live.current;
      const empty = state.doc.content.size <= 2;
      const up = neighborText(editor.view.dom, b.id, 'up');
      holdKeys(
        afterTyping(async (tx) => {
          const out = await tx.mergeText(b.id);
          if (out || !empty || i === 0 || c.blocks.length < 2) return out;
          // An empty line after something that is not text goes; the caret ends the text above.
          await tx.deleteBlock(b.id);
          return up ? { into: up, offset: -1 } : null;
        }),
        async (out): Promise<Landing> => {
          if (!out || out.into === b.id) return null;
          await c.whenPage((p) => !p.byId.has(b.id));
          return { id: out.into, at: out.offset < 0 ? 'end' : out.offset };
        },
      );
      return true;
    },

    deleteForward() {
      const { state } = editor;
      const { selection } = state;
      const size = state.doc.content.size - 2;
      if (!selection.empty || selection.$from.parentOffset < size) return false;
      const { ctx: c, index: i } = live.current;
      const next = c.blocks[i + 1];
      if (!next || next.kind !== 'text') return false;
      const nextStyle = next.props.style;
      if (nextStyle !== undefined && nextStyle !== 'body') return false;
      // The block below joins this one: keys typed meanwhile go at the join, after its text shows.
      holdKeys(
        afterTyping((tx) => tx.mergeText(next.id)),
        async (out): Promise<Landing> => {
          if (!out) return null;
          await live.current.ctx.whenPage((p) => !p.byId.has(next.id));
          return { id: out.into, at: out.offset < 0 ? 'end' : out.offset };
        },
      );
      return true;
    },

    arrow(dir) {
      const s = slashRef.current;
      if (s && (dir === 'up' || dir === 'down')) {
        const n = listed().length;
        if (n) setSlash({ ...s, active: (s.active + (dir === 'up' ? n - 1 : 1)) % n });
        return true;
      }
      const { state, view } = editor;
      const { selection } = state;
      const id = live.current.block.id;
      if (dir === 'left' || dir === 'right') {
        if (!selection.empty) return false;
        const end = state.doc.content.size - 1;
        const atEdge = dir === 'left' ? selection.from <= 1 : selection.from >= end;
        if (!atEdge) return false;
        const next = neighborText(view.dom, id, dir === 'left' ? 'up' : 'down');
        if (!next) return false;
        requestFocus(next, dir === 'left' ? 'end' : 'start');
        return true;
      }
      let edge: boolean;
      try {
        edge = view.endOfTextblock(dir);
      } catch {
        // No layout (tests): only from the very start or end.
        edge = dir === 'up' ? selection.from <= 1 : selection.from >= state.doc.content.size - 1;
      }
      if (!edge) return false;
      const next = neighborText(view.dom, id, dir);
      if (!next) return false;
      const x = caretBox(selection.head)?.left;
      requestFocus(
        next,
        x === undefined
          ? dir === 'up'
            ? 'end'
            : 'start'
          : { x, edge: dir === 'up' ? 'last' : 'first' },
      );
      return true;
    },

    extend(dir) {
      const sel = blockSelection;
      if (!sel || slashRef.current) return false;
      const { state, view } = editor;
      let edge: boolean;
      try {
        edge = view.endOfTextblock(dir);
      } catch {
        // No layout (tests): only from the very start or end.
        const { head } = state.selection;
        edge = dir === 'up' ? head <= 1 : head >= state.doc.content.size - 1;
      }
      if (!edge) return false;
      const { block: b, ctx: c, index: i } = live.current;
      const next = c.blocks[dir === 'up' ? i - 1 : i + 1];
      sel.select(b.id, next?.id ?? b.id);
      return true;
    },

    selectAll() {
      const sel = blockSelection;
      if (!sel) return false;
      const { selection, doc } = editor.state;
      const whole = selection.from <= 1 && selection.to >= doc.content.size - 1;
      if (!whole && doc.content.size > 2) return false;
      sel.selectAll();
      return true;
    },

    escape() {
      if (slashRef.current) {
        closeSlash();
        return true;
      }
      // Out of the text to the block's own controls, so Tab goes on from there, not from the top.
      const handle = editor.view.dom
        .closest('[data-block]')
        ?.querySelector<HTMLElement>('[data-drag-handle]');
      editor.commands.blur();
      handle?.focus();
      return true;
    },

    tab(shift) {
      const s = slashRef.current;
      if (s) {
        const item = listed()[s.active];
        if (item) pick(item);
        return true;
      }
      // Tab never leaves a line (AU-5, audit 2026-11-29: it moved the focus to the block's
      // buttons and the letters typed next were lost); Esc does. A list item nests under the item
      // above it, at most one level deeper than that item, as in the notebook; other lines keep
      // the key.
      const { block: b, style: st, ctx: c, index: i } = live.current;
      if (!LIST_STYLES.has(st)) return true;
      const indent = indentOf(b.props);
      const above = c.blocks[i - 1];
      const deepest =
        above?.kind === 'text' && LIST_STYLES.has(above.props.style as string)
          ? Math.min(MAX_INDENT, indentOf(above.props) + 1)
          : 0;
      const next = shift ? Math.max(0, indent - 1) : Math.min(deepest, indent + 1);
      if (next !== indent) {
        const doc = takePending();
        void write({ ...(doc ? { doc } : {}), indent: next || null });
      }
      return true;
    },

    undo() {
      flush();
      sent.current = [];
      void live.current.ctx.run((ed) => ed.undo());
      return true;
    },

    redo() {
      flush();
      sent.current = [];
      void live.current.ctx.run((ed) => ed.redo());
      return true;
    },

    link() {
      const { state } = editor;
      if (state.selection.empty) {
        if (!editor.isActive('link')) return true;
        editor.chain().extendMarkRange('link').run();
      }
      setLinkAsk((n) => n + 1);
      return true;
    },

    slash(pos) {
      const next = { from: pos, query: '', active: 0 };
      // Typing on before the next render still filters.
      slashRef.current = next;
      setSlash(next);
      // The "/" is typed after this; the menu opens under it.
      requestAnimationFrame(() => setCaret(caretBox(pos)));
      setCaret(caretBox(pos));
    },

    shortcut(sc) {
      applyShortcut(sc);
    },

    paste,

    placeholder() {
      const st = live.current.style;
      if (slashRef.current) return '';
      if (st === 'body') return editor.isFocused ? t('page.text.slashHint') : '';
      return t(`page.textPlaceholder.${st}`);
    },
  };

  const keys = (mac: string, other: string) => (isMac ? mac : other);
  return (
    <>
      <EditorContent editor={editor} className={className} />
      <FormatToolbar
        editor={editor}
        blockId={block.id}
        style={style}
        linkAsk={linkAsk}
        keys={keys}
        hidden={slash !== null}
        onStyle={(next) => {
          const doc = takePending();
          void write({ ...(doc ? { doc } : {}), ...stylePatch(next, live.current.block.props) });
        }}
      />
      {slash && caret && (
        <SlashMenu
          id={listId}
          items={shown}
          query={slash.query}
          active={slashActive}
          anchor={caret}
          onActive={(i) => setSlash((s) => (s ? { ...s, active: i } : s))}
          onPick={pick}
        />
      )}
    </>
  );
}

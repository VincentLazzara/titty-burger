// The notebook (WP-10.25, F13, R-29 to R-33, 07 §4.7, ADR-0017): a note edited as one Tiptap
// document on a sheet of paper, with the collection page's slash menu, floating format toolbar and
// Markdown shortcuts, limited to what Markdown holds. The note stays Markdown in `body_md`: the
// document is read from the note's blocks with their source, and a change writes back only the
// blocks the user changed (core/notes/markdown.ts), so opening and closing a note writes nothing.
// Writes go through the note saver (450 ms) to `account.editNote`, which records a revision; the
// header says "Saving…" then "Saved", which fades after 1.2 s (audit #49). A note edited on two
// devices apart shows both versions with Keep and Combine.
//
// Two sizes: `sheet` is the overlay's main pane (and, expanded, the whole window): the paper, a
// title in Newsreader 32 px and the body in Newsreader 17/28 px. `compact` is the note of any
// other item in the details column (Direction A: "these aren't speaker notes, they're our personal
// ideas"): its own paper sheet, ruled every line, headed "Your note" with "Open as notebook", the
// body in Newsreader 17/28 px, growing to fill the column and scrolling inside.
import type { Row } from '@saver/extension/sync/merge';
import { redoDepth, undoDepth } from '@tiptap/pm/history';
import { NodeSelection } from '@tiptap/pm/state';
import type { Editor, JSONContent } from '@tiptap/react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BookOpen, Maximize2, Minimize2, PenLine } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  noteDoc,
  parseNote,
  writeNote,
  type DocJSON,
  type NoteSource,
} from '@/core/notes/markdown';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { pressable } from '@/ui/kit/pressable';
import { Tip } from '@/ui/kit/popover';
import { DUR, DUR_FAST } from '@/ui/kit/motion';
import { act } from '@/ui/library/organize/errors';
import { NoteSaver, type SaveState } from '@/ui/library/organize/note_saver';
import { handOnUndoKey, undoKey } from '@/ui/library/undo';
import { FormatToolbar } from '@/ui/page/editor/FormatToolbar';
import { watchTyping } from '@/ui/page/editor/typing_rescue';
import {
  filterSlash,
  optionId,
  SlashMenu,
  type CaretBox,
  type SlashItem,
} from '@/ui/page/editor/SlashMenu';
import { NoteAssetError, noteAssetBlob, saveNoteImage, saveSketch } from './assets';
import { applyStyle, currentStyle, NOTEBOOK_STYLES, notebookSlashItems } from './blocks';
import { inConflict, NoteConflict } from './Conflict';
import { IMAGE_ALT, NotebookContext, type NotebookContextValue } from './context';
import { DragHandle } from './DragHandle';
import { notebookExtensions, type HandlersRef } from './extensions';
import '@/styles/notebook.css';

/**
 * `embed`: a page of a collection page's notebook block (ui/page/blocks/NotebookBlock.tsx): the
 * body alone, in the page's colors and fonts; the block draws the page's name and the save line.
 */
export type NotebookVariant = 'sheet' | 'compact' | 'embed';

export interface NotebookProps {
  item: Row;
  /** The item's note revisions (for conflicts). */
  revisions: Row[];
  variant: NotebookVariant;
  /** The sheet fills the window (Expand, ⌘⇧F). */
  expanded?: boolean;
  /** Expand or bring back the sheet; no button without it. */
  onExpand?(): void;
  /** Opens this note full size (the compact editor's "Open as notebook"). */
  onOpen?(): void;
  /** More controls at the end of the sheet's header (the overlay's details toggle). */
  actions?: ReactNode;
  /** Hands the host the editor once it exists (and null when it goes). */
  onEditor?(editor: Editor | null): void;
  /** The save state, for a host that shows the save line itself (`embed`). */
  onSaveState?(state: SaveState): void;
  /** The text's accessible name (default "Note"). */
  label?: string;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const keys = (mac: string, other: string) => (isMac ? mac : other);
/** How long "Saved" stays before it fades (audit #49). */
export const SAVED_SHOWN_MS = 1200;

/**
 * The editors open on each note in this tab, oldest first (review 2026-11-29): two live editors
 * on one note save over each other (an editor with an edit waiting ignores the note's newer text,
 * and this device's unpushed revision is edited in place). Only the newest one edits; an older
 * one saves what it has and shows the note read-only until the newer one closes (a page's
 * notebook block under the note's full-screen sheet).
 */
const holders = new Map<string, symbol[]>();
const heldListeners = new Set<() => void>();
const heldChanged = () => {
  for (const listener of heldListeners) listener();
};
const subscribeHeld = (listener: () => void) => {
  heldListeners.add(listener);
  return () => void heldListeners.delete(listener);
};

/** True while this editor is the newest open on the note (one not yet counted is). */
function useLiveEditor(itemId: string): boolean {
  const [token] = useState(() => Symbol(itemId));
  useLayoutEffect(() => {
    holders.set(itemId, [...(holders.get(itemId) ?? []), token]);
    heldChanged();
    return () => {
      const rest = (holders.get(itemId) ?? []).filter((t) => t !== token);
      if (rest.length) holders.set(itemId, rest);
      else holders.delete(itemId);
      heldChanged();
    };
  }, [itemId, token]);
  return useSyncExternalStore(
    subscribeHeld,
    () => {
      const list = holders.get(itemId);
      return !list?.includes(token) || list[list.length - 1] === token;
    },
    () => true,
  );
}

export function Notebook(props: NotebookProps) {
  // One editor per item: paging the overlay saves the waiting edit to the item it was typed for.
  return <NotebookFor key={props.item.id} {...props} />;
}

/** The header's save line: "Saving…", then "Saved" for 1.2 s, then nothing. */
export function useSaveLine(state: SaveState): 'saving' | 'saved' | null {
  const [shown, setShown] = useState<'saving' | 'saved' | null>(null);
  useEffect(() => {
    if (state === 'saving') return setShown('saving');
    if (state !== 'saved') return setShown(null);
    setShown('saved');
    const timer = setTimeout(() => setShown(null), SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return shown;
}

export function SaveLine({ state }: { state: SaveState }) {
  const shown = useSaveLine(state);
  const reduce = useReducedMotion();
  return (
    <span className="nb-save" role="status" aria-live="polite" data-save-state={shown ?? 'idle'}>
      <AnimatePresence initial={false}>
        {shown && (
          <motion.span
            key={shown}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : shown === 'saved' ? DUR : DUR_FAST }}
          >
            {shown === 'saving' ? t('notebook.saving') : t('notebook.saved')}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

function HeaderButton({
  label,
  shortcut,
  onClick,
  children,
  ...rest
}: {
  label: string;
  shortcut?: string;
  onClick(): void;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        onClick={onClick}
        className={cn('nb-head-button', pressable)}
        {...rest}
      >
        {children}
      </button>
    </Tip>
  );
}

interface SlashState {
  /** Where the "/" is. */
  from: number;
  query: string;
  active: number;
}

function NotebookFor({
  item,
  revisions,
  variant,
  expanded,
  onExpand,
  onOpen,
  actions,
  onEditor,
  onSaveState,
  label,
}: NotebookProps) {
  const { account, cache, library, notify } = useApp();
  // In Trash, or open in a newer editor of this tab: shown, not edited.
  const live = useLiveEditor(item.id);
  const readOnly = item.deleted_at != null || !live;
  const conflict = inConflict(item, revisions);
  const body = (item.body_md as string | null) ?? '';
  const assets = library.assets.get(item.id);
  const [state, setState] = useState<SaveState>('idle');
  const [saver] = useState(
    () => new NoteSaver((md) => act(notify, () => account.editNote(item.id, md)), setState),
  );
  useEffect(() => () => void saver.flush(), [saver]);
  // A newer editor took the note: what this one has is saved first, so the newer one shows it.
  useEffect(() => {
    if (!live) void saver.flush();
  }, [live, saver]);
  const saveHost = useRef(onSaveState);
  saveHost.current = onSaveState;
  useEffect(() => saveHost.current?.(state), [state]);
  // As the page goes (a reload, a closed tab), typing not stored yet is kept, with the text it was
  // typed on, and the next load takes it back (typing_rescue; round 2 review, 2026-11-29).
  const storedBody = useRef(body);
  storedBody.current = body;
  useEffect(
    () =>
      watchTyping(() => {
        const md = saver.unsaved();
        return md === null
          ? null
          : { kind: 'note', item: item.id, md, from: [storedBody.current, ...saver.sent] };
      }),
    [saver, item.id],
  );

  // The note as read, and the Markdown this editor last handed the saver.
  const base = useRef<NoteSource>(parseNote(body));
  const written = useRef(body);
  // A note with no title of its own whose first line is a heading: that heading is its title, and
  // no empty "Untitled" field sits above it (AU-9, round 2, 2026-11-29). Read as the note opens, so
  // a heading typed into an untitled note does not make the field jump away. The field comes back,
  // and then stays, once the note has a title of its own (given on another device too) or, when
  // the text is left, its first line is no longer a heading (round 2 review).
  const titled = Boolean(String(item.title ?? '').trim());
  const [headed, setHeaded] = useState(
    () => !titled && noteDoc(base.current).content?.[0]?.type === 'heading',
  );
  useEffect(() => {
    if (titled) setHeaded(false);
  }, [titled]);

  const handlers: HandlersRef = useRef(null);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const [caret, setCaret] = useState<CaretBox | null>(null);
  const [linkAsk, setLinkAsk] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const items = useMemo(() => notebookSlashItems(), []);

  const closeSlash = () => {
    slashRef.current = null;
    setSlash(null);
  };

  const editor = useEditor(
    {
      extensions: notebookExtensions(handlers, {
        placeholder: (node, empty) => {
          if (slashRef.current) return '';
          if (empty)
            return t(
              variant === 'sheet'
                ? 'notebook.placeholder'
                : variant === 'embed'
                  ? 'page.notebook.placeholder'
                  : 'note.sheetPlaceholder',
            );
          if (node.type.name === 'heading') return t('notebook.placeholder.heading');
          return t('notebook.emptyLine');
        },
      }),
      content: noteDoc(base.current),
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: cn('nb-prose', variant === 'compact' && 'is-compact'),
          'aria-label': label ?? t('note.title'),
          'aria-multiline': 'true',
          role: 'textbox',
          'data-notebook-editor': '',
          spellcheck: 'true',
        },
        // A page of a collection page's notebook hands a ⌘Z (⇧⌘Z) its own history has no step for
        // to the page: just moved in, its toast offers Undo (round 2 review, ui/library/undo.ts).
        handleKeyDown: (view, event) => {
          const dir = variant === 'embed' ? undoKey(event) : null;
          if (dir && (dir === 'undo' ? undoDepth(view.state) : redoDepth(view.state)) === 0)
            handOnUndoKey(event);
          return false;
        },
      },
      onUpdate: ({ editor: ed }) => {
        const md = writeNote(ed.getJSON() as DocJSON, base.current);
        if (md === written.current) return;
        written.current = md;
        saver.change(md);
      },
      onSelectionUpdate: () => follow.current(),
      onBlur: ({ editor: ed, event }) => {
        const to = event.relatedTarget as HTMLElement | null;
        if (!to?.closest?.('.page-slash')) closeSlash();
        void saver.flush();
        // The heading that named the note is gone: the field to name it comes back.
        if (ed.state.doc.firstChild?.type.name !== 'heading') setHeaded(false);
      },
    },
    [],
  );

  // The note changed: our own save comes back as the text we wrote and only becomes the base;
  // another device's change shows unless this editor has text the note does not have yet.
  useEffect(() => {
    if (body === written.current) {
      base.current = parseNote(body);
      return;
    }
    if (saver.editing || !editor || editor.isDestroyed) return;
    base.current = parseNote(body);
    written.current = body;
    const { from } = editor.state.selection;
    // Not a step of this editor's own: ⌘Z must not take back a text that arrived (another
    // device's, or a page just moved in), nor save the old one over it (round 2 review; RichText
    // shows a remote doc the same way).
    editor
      .chain()
      .command(({ tr }) => {
        tr.setMeta('addToHistory', false);
        return true;
      })
      .setContent(noteDoc(base.current), { emitUpdate: false })
      .run();
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection(Math.min(from, Math.max(0, end - 1)));
  }, [body, editor, saver]);

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  const host = useRef(onEditor);
  host.current = onEditor;
  useEffect(() => {
    host.current?.(editor);
    return () => host.current?.(null);
  }, [editor]);

  const style = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? currentStyle(e) : 'body'),
  });

  function caretBox(pos: number): CaretBox | null {
    try {
      const c = editor!.view.coordsAtPos(pos);
      return { left: c.left, top: c.top, bottom: c.bottom };
    } catch {
      return null;
    }
  }

  /** Where the slash menu is after a change: its query, or closed when the caret left it. */
  function followSlash() {
    const s = slashRef.current;
    if (!s || !editor || editor.isDestroyed) return;
    const { selection, doc } = editor.state;
    const ok =
      selection.empty &&
      selection.from > s.from &&
      s.from < doc.content.size &&
      doc.textBetween(s.from, s.from + 1) === '/';
    const query = ok ? doc.textBetween(s.from + 1, selection.from, ' ', ' ') : '';
    if (!ok || query.length > 32 || /\s\s|^\s/.test(query)) return closeSlash();
    if (/\s$/.test(query) && filterSlash(items, query).length === 0) return closeSlash();
    if (query !== s.query) {
      const next = { ...s, query, active: 0 };
      slashRef.current = next;
      setSlash(next);
    }
    setCaret(caretBox(s.from));
  }

  const follow = useRef(followSlash);
  follow.current = followSlash;

  const shown = slash ? filterSlash(items, slash.query) : [];
  const listed = () => (slashRef.current ? filterSlash(items, slashRef.current.query) : []);
  const slashActive = slash ? Math.min(slash.active, Math.max(0, shown.length - 1)) : 0;
  const listId = `nb-slash-${item.id}`;
  const menuOpen = slash !== null && caret !== null;
  const activeId = menuOpen && shown[slashActive] ? optionId(listId, shown[slashActive]) : null;

  // The editor keeps the focus while the menu is open: it names the list it drives.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const set = (name: string, value: string | null) =>
      value === null ? dom.removeAttribute(name) : dom.setAttribute(name, value);
    set('aria-expanded', menuOpen ? 'true' : null);
    set('aria-controls', menuOpen ? listId : null);
    set('aria-autocomplete', menuOpen ? 'list' : null);
    set('aria-activedescendant', activeId);
  }, [editor, menuOpen, listId, activeId]);

  async function addImages(files: File[], pos: number | null) {
    if (!editor || readOnly) return;
    for (const file of files) {
      try {
        const id = await saveNoteImage(account, item.id, file);
        if (editor.isDestroyed) return;
        insertBlock(editor, { type: 'noteImage', attrs: { asset: id, alt: IMAGE_ALT } }, pos);
        pos = null;
      } catch (error) {
        const reason = error instanceof NoteAssetError ? error.reason : 'failed';
        notify(t(`notebook.image.${reason}`), 'error');
      }
    }
  }

  function pick(choice: SlashItem) {
    const s = slashRef.current;
    if (!s || !editor) return;
    closeSlash();
    const end = editor.state.selection.from;
    editor
      .chain()
      .command(({ tr }) => {
        tr.delete(s.from, Math.max(s.from + 1, end));
        return true;
      })
      .run();
    const action = choice.action;
    if (action.type === 'style') {
      applyStyle(editor, action.style);
      return;
    }
    if (action.type !== 'insert') return;
    const chain = editor.chain().focus();
    switch (action.preset) {
      case 'code':
        chain.setCodeBlock().run();
        break;
      case 'divider':
        chain.setHorizontalRule().run();
        break;
      case 'image':
        picker.current?.click();
        break;
      case 'sketch':
        insertBlock(editor, { type: 'sketch', attrs: { png: null, data: null, alt: '' } }, null);
        break;
    }
  }

  handlers.current = {
    slash(pos) {
      const next = { from: pos, query: '', active: 0 };
      slashRef.current = next;
      setSlash(next);
      requestAnimationFrame(() => setCaret(caretBox(pos)));
      setCaret(caretBox(pos));
    },
    slashKey(key) {
      const s = slashRef.current;
      if (!s) return false;
      const n = listed().length;
      switch (key) {
        case 'ArrowDown':
        case 'ArrowUp':
          if (n) setSlash({ ...s, active: (s.active + (key === 'ArrowUp' ? n - 1 : 1)) % n });
          return true;
        case 'Enter':
        case 'Tab': {
          const choice = listed()[Math.min(s.active, n - 1)];
          if (choice) pick(choice);
          else closeSlash();
          return Boolean(choice) || key === 'Tab';
        }
        case 'Escape':
          closeSlash();
          return true;
        default:
          return false;
      }
    },
    link() {
      if (!editor) return false;
      if (editor.state.selection.empty) {
        if (!editor.isActive('link')) return true;
        editor.chain().extendMarkRange('link').run();
      }
      setLinkAsk((n) => n + 1);
      return true;
    },
    escape() {
      // A first Escape leaves the text; the next one reaches the overlay.
      editor?.commands.blur();
      return true;
    },
    files(files, pos) {
      void addImages(files, pos);
    },
    notice(message) {
      notify(message);
    },
  };

  const nb: NotebookContextValue = {
    itemId: item.id,
    assets,
    readOnly,
    blob: (id) => noteAssetBlob(account, cache, library.assets.get(item.id), id),
    saveSketch: (data) => saveSketch(account, item.id, data),
    fail: (message) => notify(message, 'error'),
  };

  const title = variant === 'sheet' && !headed && (
    <TitleField item={item} readOnly={readOnly} onEnter={() => editor?.commands.focus('start')} />
  );

  const head =
    variant === 'embed' ? null : variant === 'sheet' ? (
      <div className="nb-head">
        <span className="nb-head-label">
          <BookOpen aria-hidden className="size-3.5" />
          {t(`type.${item.type as string}`)}
        </span>
        <SaveLine state={state} />
        <span className="flex-1" />
        {onExpand && (
          <HeaderButton
            label={expanded ? t('notebook.collapse') : t('notebook.expand')}
            shortcut={keys('⇧⌘F', 'Ctrl+Shift+F')}
            onClick={onExpand}
            data-notebook-expand={expanded ? 'on' : 'off'}
          >
            {expanded ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </HeaderButton>
        )}
        {actions}
      </div>
    ) : (
      <div className="nb-compact-head">
        <h3 className="nb-compact-label">
          <PenLine aria-hidden strokeWidth={2} />
          {t('note.yours')}
        </h3>
        <SaveLine state={state} />
        <span className="flex-1" />
        {onOpen && !conflict && (
          <button
            type="button"
            className={cn('nb-open', pressable)}
            onClick={onOpen}
            data-open-notebook=""
          >
            <BookOpen aria-hidden className="size-3.5" />
            {t('notebook.open')}
          </button>
        )}
      </div>
    );

  return (
    <NotebookContext.Provider value={nb}>
      <div
        className={cn('nb', `nb-is-${variant}`)}
        data-notebook={variant}
        data-expanded={expanded ? '' : undefined}
        data-elsewhere={live ? undefined : ''}
      >
        {head}
        {!live && (
          <p className="nb-elsewhere" role="status" data-notebook-elsewhere="">
            {t('notebook.elsewhere')}
          </p>
        )}
        <div className="nb-scroll">
          <div ref={sheet} className="nb-sheet" data-readonly={readOnly ? '' : undefined}>
            {title}
            {conflict ? (
              <NoteConflict item={item} revisions={revisions} />
            ) : (
              editor && (
                <>
                  <EditorContent editor={editor} className="nb-body" />
                  {!readOnly && <DragHandle editor={editor} sheet={sheet} />}
                </>
              )
            )}
          </div>
        </div>
        {editor && !conflict && !readOnly && (
          <>
            <FormatToolbar
              editor={editor}
              blockId={item.id}
              style={style ?? 'body'}
              linkAsk={linkAsk}
              keys={keys}
              hidden={slash !== null}
              onStyle={(next) => applyStyle(editor, next)}
              styles={NOTEBOOK_STYLES}
              colors={false}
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
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label={t('notebook.image.pick')}
              data-notebook-picker=""
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) void addImages(files, null);
              }}
            />
          </>
        )}
      </div>
    </NotebookContext.Provider>
  );
}

/**
 * Puts a picture or a sketch on a line of its own (they are top-level blocks, one Markdown line
 * each): in place of the empty line the caret is on, else after the block at `pos` or the caret.
 */
export function insertBlock(editor: Editor, node: JSONContent, pos: number | null): void {
  const { state } = editor;
  const chain = editor.chain().focus(undefined, { scrollIntoView: false });
  const sel = state.selection;
  if (pos !== null) {
    const $pos = state.doc.resolve(Math.min(pos, state.doc.content.size));
    chain.insertContentAt($pos.depth ? $pos.after(1) : pos, node).run();
    return;
  }
  if (sel instanceof NodeSelection || sel.$from.depth === 0) {
    chain.insertContentAt(sel.to, node).run();
    return;
  }
  const top = sel.$from.node(1);
  if (top.type.name === 'paragraph' && top.content.size === 0) {
    chain.insertContentAt({ from: sel.$from.before(1), to: sel.$from.after(1) }, node).run();
  } else chain.insertContentAt(sel.$from.after(1), node).run();
}

/** The sheet's title (items.title): Newsreader 32 px, saved like the note after a pause. */
function TitleField({
  item,
  readOnly,
  onEnter,
}: {
  item: Row;
  readOnly: boolean;
  onEnter(): void;
}) {
  const { account, notify } = useApp();
  const stored = (item.title as string | null) ?? '';
  const [text, setText] = useState(stored);
  const [saver] = useState(
    () =>
      new NoteSaver(
        (value) =>
          act(notify, () => account.write('items', item.id, { title: value.trim() || null })),
        () => undefined,
      ),
  );
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!saver.editing) setText(stored);
  }, [stored, saver]);
  useEffect(() => () => void saver.flush(), [saver]);
  // Kept as the page goes, as the note's text is (typing_rescue).
  const storedTitle = useRef(stored);
  storedTitle.current = stored;
  useEffect(
    () =>
      watchTyping(() => {
        const title = saver.unsaved();
        return title === null
          ? null
          : { kind: 'title', item: item.id, title, from: [storedTitle.current, ...saver.sent] };
      }),
    [saver, item.id],
  );
  // The title grows with its lines, with no handle.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={field}
      rows={1}
      value={text}
      readOnly={readOnly}
      placeholder={readOnly ? '' : t('notebook.titlePlaceholder')}
      aria-label={t('notebook.titleLabel')}
      className="nb-title"
      data-notebook-title=""
      onChange={(e) => {
        const value = e.target.value.replace(/\n/g, ' ');
        setText(value);
        saver.change(value);
      }}
      onBlur={() => void saver.flush()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || (e.key === 'ArrowDown' && isAtEnd(e.currentTarget))) {
          e.preventDefault();
          void saver.flush();
          onEnter();
        }
      }}
    />
  );
}

const isAtEnd = (el: HTMLTextAreaElement) =>
  el.selectionStart === el.value.length && el.selectionEnd === el.value.length;

/** The editor of a mounted notebook (tests and the overlay's shortcuts). */
export type NotebookEditor = Editor;

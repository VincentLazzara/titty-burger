// A notebook on a collection page (the user, 2026-11-29: "Why cant we have notebooks / GROUPED
// notes. Text box SINGLE where I can paste markdown have it formatted. Have pages. Name pages. Add
// images ... This should be wrapped in a block"): one bordered sheet in the page's colors and
// fonts that holds named pages (core/page/notebook.ts: each page is a note of the collection).
// Its head shows the pages as tabs: "+" adds one and names it in place, a double-click (or F2, or
// the page menu) renames one, dragging a tab (or ⌥← and ⌥→ on it) moves it, and the page menu
// deletes the open page with Undo in the toast. Under the head the open page is the notebook
// editor (ui/notebook, `embed`): one document, so pasted Markdown arrives formatted, Enter makes
// a new line in it, and pictures pasted or dropped are the note's own. It grows with its text up
// to most of the window, then scrolls inside; "Open full screen" opens the page's notebook sheet.
// The arrows move along the tabs and open each page; Enter or ↓ goes into the page.
import type { Row } from '@saver/extension/sync/merge';
import type { Editor } from '@tiptap/react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Ellipsis,
  Maximize2,
  PenLine,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useItemRows } from '@/data/library';
import {
  addPage,
  deletePage,
  undoDeletePage,
  movePage,
  notebookPages,
  pageName,
  renamePage,
  type NotebookDeps,
} from '@/core/page/notebook';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import type { SaveState } from '@/ui/library/organize/note_saver';
import { Notebook, SaveLine } from '@/ui/notebook/Notebook';
import { usePage } from '../context';
import { useItemHandlers } from '../items/handlers';
import { offerPageUndo } from '../undo_toast';
import type { BlockProps } from './registry';
import '@/styles/page_notebook.css';

/** The drag of a page's tab (its own type, so nothing else reads it as text or a link). */
const PAGE_DRAG = 'application/x-saver-notebook-page';

/** The page a notebook opens on once it shows (text just moved into it), by block. */
const toOpen = new Map<string, string>();
export function openOnShow(blockId: string, pageId: string): void {
  toOpen.set(blockId, pageId);
}

export interface NotebookTab {
  id: string;
  /** Its name, or null when it has none ("Untitled"). */
  name: string | null;
  /** What it goes by once its own name is emptied: its first line, else null ("Untitled"). */
  untitled?: string | null;
}

export interface NotebookViewProps {
  blockId: string;
  pages: readonly NotebookTab[];
  /** The page on show. */
  openId: string | null;
  /** The page whose name is being edited. */
  renaming: string | null;
  save: SaveState;
  onSelect(id: string): void;
  onAdd(): void;
  onRenameStart(id: string): void;
  /** The name typed (null: cancelled); `then` is where the focus goes. */
  onRename(id: string, name: string | null, then: 'page' | 'tab'): void;
  onMove(id: string, index: number): void;
  onDelete(id: string): void;
  onFull(id: string): void;
  /** Enter or ↓ on a tab: into its page. */
  onEnter(id: string): void;
  /** The open page's editor. */
  children?: ReactNode;
}

const tabLabel = (name: string | null) => name ?? t('page.notebook.untitled');

export function NotebookView({
  blockId,
  pages,
  openId,
  renaming,
  save,
  onSelect,
  onAdd,
  onRenameStart,
  onRename,
  onMove,
  onDelete,
  onFull,
  onEnter,
  children,
}: NotebookViewProps) {
  const tabs = useRef(new Map<string, HTMLElement>());
  const strip = useRef<HTMLDivElement>(null);
  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  // A tab moved or renamed with the keyboard keeps the focus once the page shows it.
  const [refocus, setRefocus] = useState<string | null>(null);
  // While the pointer is on the tabs, a name that changes by itself (a page takes its first
  // line's name once its save lands; another device renames it) waits until the pointer leaves,
  // so no tab moves under it (round 2, 2026-11-29). A name typed here shows at once.
  const [held, setHeld] = useState<ReadonlyMap<string, string | null> | null>(null);
  const nameOf = (p: NotebookTab) => (held?.has(p.id) ? (held.get(p.id) ?? null) : p.name);
  const hold = () => setHeld(new Map(pages.map((p) => [p.id, p.name])));
  // A page added while the pointer is there is held from then on too.
  useEffect(() => {
    if (!held || pages.every((p) => held.has(p.id))) return;
    setHeld(
      new Map([
        ...held,
        ...pages.filter((p) => !held.has(p.id)).map((p) => [p.id, p.name] as const),
      ]),
    );
  }, [held, pages]);
  const at = pages.findIndex((p) => p.id === openId);
  const open = at >= 0 ? pages[at] : undefined;
  const tabId = (id: string) => `nb-${blockId}-tab-${id}`;
  const panelId = `nb-${blockId}-panel`;

  useLayoutEffect(() => {
    if (!refocus) return;
    const el = tabs.current.get(refocus);
    if (!el) return;
    el.focus();
    setRefocus(null);
  });

  // The open tab stays in view in a strip that scrolls (a phone, many pages).
  useEffect(() => {
    const el = openId ? tabs.current.get(openId) : undefined;
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [openId]);

  const select = (id: string) => {
    onSelect(id);
    setRefocus(id);
  };

  const onTabKey = (e: KeyboardEvent, i: number) => {
    const id = pages[i].id;
    if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      e.stopPropagation();
      const to = i + (e.key === 'ArrowLeft' ? -1 : 1);
      if (to >= 0 && to < pages.length) {
        onMove(id, to);
        setRefocus(id);
      }
      return;
    }
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    let to: number;
    switch (e.key) {
      case 'ArrowLeft':
        to = (i - 1 + pages.length) % pages.length;
        break;
      case 'ArrowRight':
        to = (i + 1) % pages.length;
        break;
      case 'Home':
        to = 0;
        break;
      case 'End':
        to = pages.length - 1;
        break;
      case 'F2':
        e.preventDefault();
        onRenameStart(id);
        return;
      case 'Enter':
      case 'ArrowDown':
        e.preventDefault();
        if (id !== openId) onSelect(id);
        onEnter(id);
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    select(pages[to].id);
  };

  const onDragOver = (e: DragEvent, id: string) => {
    const from = dragging.current;
    if (!from || !e.dataTransfer.types.includes(PAGE_DRAG)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const box = e.currentTarget.getBoundingClientRect();
    const side = e.clientX < box.left + box.width / 2 ? 'before' : 'after';
    if (drop?.id !== id || drop.side !== side) setDrop({ id, side });
  };

  const onDrop = (e: DragEvent, id: string) => {
    const from = dragging.current;
    if (!from || !e.dataTransfer.types.includes(PAGE_DRAG)) return;
    e.preventDefault();
    e.stopPropagation();
    const side = drop?.id === id ? drop.side : 'before';
    dragging.current = null;
    setDrop(null);
    if (from === id) return;
    const others = pages.filter((p) => p.id !== from).map((p) => p.id);
    const index = others.indexOf(id) + (side === 'after' ? 1 : 0);
    const before = pages.findIndex((p) => p.id === from);
    if (index !== before) onMove(from, index);
  };

  return (
    <section
      className="pnb"
      aria-label={t('page.notebook.label', { count: pages.length })}
      data-notebook-block={blockId}
      data-pages={pages.length}
    >
      <div className="pnb-head">
        <BookOpen aria-hidden className="pnb-mark" />
        <div
          ref={strip}
          role="tablist"
          aria-label={t('page.notebook.pages')}
          aria-orientation="horizontal"
          className="pnb-tabs"
          onPointerEnter={hold}
          onPointerLeave={() => setHeld(null)}
        >
          {pages.map((p, i) => {
            const selected = p.id === openId;
            if (p.id === renaming) {
              return (
                <span
                  key={p.id}
                  role="tab"
                  id={tabId(p.id)}
                  aria-selected={selected}
                  aria-controls={panelId}
                  className="pnb-tab pnb-tab-naming"
                  ref={(el) => {
                    if (el) tabs.current.set(p.id, el);
                    else tabs.current.delete(p.id);
                  }}
                >
                  <NameField
                    initial={nameOf(p) ?? ''}
                    onDone={(name, then) => {
                      onRename(p.id, name, then);
                      // The name typed shows at once, held or not; emptied, what the page then
                      // goes by (round 2 review: the old name stayed).
                      if (name !== null) {
                        const typed = name.replace(/\s+/g, ' ').trim() || (p.untitled ?? null);
                        setHeld((h) => h && new Map(h).set(p.id, typed));
                      }
                      if (then === 'tab') setRefocus(p.id);
                    }}
                  />
                </span>
              );
            }
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                id={tabId(p.id)}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected || (!open && i === 0) ? 0 : -1}
                className="pnb-tab"
                data-page-tab={p.id}
                data-drop={drop?.id === p.id ? drop.side : undefined}
                draggable
                ref={(el) => {
                  if (el) tabs.current.set(p.id, el);
                  else tabs.current.delete(p.id);
                }}
                onClick={() => onSelect(p.id)}
                onDoubleClick={() => onRenameStart(p.id)}
                onKeyDown={(e) => onTabKey(e, i)}
                onDragStart={(e) => {
                  dragging.current = p.id;
                  e.dataTransfer.setData(PAGE_DRAG, p.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => onDragOver(e, p.id)}
                onDragLeave={() => drop?.id === p.id && setDrop(null)}
                onDrop={(e) => onDrop(e, p.id)}
                onDragEnd={() => {
                  dragging.current = null;
                  setDrop(null);
                }}
              >
                <span className="pnb-tab-name">{tabLabel(nameOf(p))}</span>
              </button>
            );
          })}
        </div>
        <span className="pnb-spacer" />
        <SaveLine state={save} />
        {/* "+" sits at the head's end, not after the tabs: a tab's name changes width (a page
            takes its first line's name once its save lands), and nothing about to be clicked may
            move under the pointer (round 2, 2026-11-29). The page's own buttons keep their room
            when no page is open, so it never moves at all. */}
        <Tip label={t('page.notebook.add')}>
          <button
            type="button"
            className="pnb-icon"
            aria-label={t('page.notebook.add')}
            data-notebook-add=""
            onClick={onAdd}
          >
            <Plus aria-hidden />
          </button>
        </Tip>
        {!open && (
          <>
            <span className="pnb-slot" aria-hidden />
            <span className="pnb-slot" aria-hidden />
          </>
        )}
        {open && (
          <>
            <Tip label={t('page.notebook.full')}>
              <button
                type="button"
                className="pnb-icon"
                aria-label={t('page.notebook.full')}
                data-notebook-full=""
                onClick={() => onFull(open.id)}
              >
                <Maximize2 aria-hidden />
              </button>
            </Tip>
            <Menu>
              <MenuTrigger asChild>
                <button
                  type="button"
                  className="pnb-icon"
                  aria-label={t('page.notebook.menu')}
                  data-notebook-menu=""
                >
                  <Ellipsis aria-hidden />
                </button>
              </MenuTrigger>
              <MenuContent align="end" className="min-w-[200px]">
                <MenuItem onSelect={() => onRenameStart(open.id)}>
                  <PenLine />
                  {t('page.notebook.rename')}
                </MenuItem>
                <MenuItem disabled={at <= 0} onSelect={() => onMove(open.id, at - 1)}>
                  <ArrowLeft />
                  {t('page.notebook.moveLeft')}
                </MenuItem>
                <MenuItem
                  disabled={at >= pages.length - 1}
                  onSelect={() => onMove(open.id, at + 1)}
                >
                  <ArrowRight />
                  {t('page.notebook.moveRight')}
                </MenuItem>
                <MenuItem onSelect={() => onFull(open.id)}>
                  <Maximize2 />
                  {t('page.notebook.full')}
                </MenuItem>
                <MenuSeparator />
                <MenuItem danger onSelect={() => onDelete(open.id)} data-notebook-delete="">
                  <Trash2 />
                  {t('page.notebook.delete')}
                </MenuItem>
              </MenuContent>
            </Menu>
          </>
        )}
      </div>
      <div
        className="pnb-body"
        role="tabpanel"
        id={panelId}
        aria-labelledby={open ? tabId(open.id) : undefined}
        aria-label={open ? undefined : t('page.notebook.empty')}
      >
        {open ? (
          children
        ) : (
          <div className="pnb-empty">
            <p>{t('page.notebook.empty')}</p>
            <button type="button" className={cn('pnb-empty-add')} onClick={onAdd}>
              <Plus aria-hidden />
              {t('page.notebook.add')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** A page's name typed in place: Enter keeps it and goes into the page, Escape keeps the old. */
function NameField({
  initial,
  onDone,
}: {
  initial: string;
  onDone(name: string | null, then: 'page' | 'tab'): void;
}) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (name: string | null, then: 'page' | 'tab') => {
    if (done.current) return;
    done.current = true;
    onDone(name, then);
  };
  return (
    <input
      ref={field}
      className="pnb-name"
      aria-label={t('page.notebook.nameLabel')}
      placeholder={t('page.notebook.untitled')}
      value={value}
      size={Math.max(8, value.length + 1)}
      maxLength={120}
      data-notebook-name=""
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value, 'page');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null, 'tab');
        }
      }}
      onBlur={() => finish(value, 'tab')}
    />
  );
}

export function NotebookBlock({ block, page }: BlockProps) {
  const ctx = usePage();
  const app = useApp();
  const { onOpen } = useItemHandlers();
  // A page being deleted leaves at once: its editor closes and saves what it had first.
  const [leaving, setLeaving] = useState<string | null>(null);
  const rows = notebookPages(page, block.id).filter((r) => r.id !== leaving);
  const [picked, setPicked] = useState<string | null>(null);
  const open: Row | null = rows.find((r) => r.id === picked) ?? rows[0] ?? null;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>('idle');
  /** The open page's editor, with the page it edits. */
  const editor = useRef<{ id: string; ed: Editor } | null>(null);
  /** The page the caret goes into once its editor is there (a new page, Enter on a tab), and where. */
  const focusFor = useRef<{ id: string; at: 'start' | 'end' } | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const { editor: pageEditor, collectionId, whenPage, run } = ctx;
  const { account, organize, notify } = app;
  const deps = useMemo<NotebookDeps>(
    () => ({ editor: pageEditor, account, organize, collectionId, page: () => pageRef.current }),
    [pageEditor, account, organize, collectionId],
  );
  const itemRows = useItemRows(account, open?.id ?? null);
  const tabs = useMemo(
    () =>
      rows.map((r) => ({ id: r.id, name: pageName(r), untitled: pageName({ ...r, title: null }) })),
    [rows],
  );

  const shows = (id: string, present = true) =>
    whenPage((p) => notebookPages(p, block.id).some((r) => r.id === id) === present);

  const focusPage = (id: string | undefined = open?.id, at: 'start' | 'end' = 'end') => {
    if (!id) return;
    const now = editor.current;
    if (now && now.id === id && !now.ed.isDestroyed) {
      focusFor.current = null;
      now.ed.commands.focus(at);
    } else focusFor.current = { id, at };
  };

  const add = async (name: boolean) => {
    const id = await run(() => addPage(deps, block.id));
    if (!id) return null;
    // A page named first gets the caret from its name (Enter); else it gets it at once.
    if (!name) focusFor.current = { id, at: 'end' };
    await shows(id);
    setPicked(id);
    if (name) setRenaming(id);
    return id;
  };

  // A notebook this browser just inserted opens with the caret in its first page, made here
  // when it has none (the insert menus make the block alone).
  const starting = useRef(false);
  const fresh = ctx.fresh === block.id;
  const { clearFresh } = ctx;
  const count = rows.length;
  useEffect(() => {
    if (!fresh) return;
    const wanted = toOpen.get(block.id);
    if (wanted) {
      // Text moved in: open its page once the page shows it.
      if (!rows.some((r) => r.id === wanted)) return;
      toOpen.delete(block.id);
      setPicked(wanted);
      clearFresh();
      // Text moved in opens at its top.
      focusPage(wanted, 'start');
      return;
    }
    if (count > 0) {
      clearFresh();
      focusPage();
      return;
    }
    if (starting.current) return;
    starting.current = true;
    // A first page that failed: the empty notebook offers "New page" (and a fresh insert retries).
    void add(false)
      .then((id) => {
        if (!id) starting.current = false;
      })
      .finally(clearFresh);
    // add and focusPage read refs and the page as it is: they need not rerun the effect.
  }, [fresh, count, clearFresh]);

  const remove = async (id: string) => {
    const at = rows.findIndex((r) => r.id === id);
    if (at < 0) return;
    const name = pageName(rows[at]) ?? t('page.notebook.untitled');
    const next = rows[at + 1] ?? rows[at - 1] ?? null;
    // The page's editor goes first (its unmount saves a waiting edit), then the page to Trash.
    setLeaving(id);
    setPicked(next?.id ?? null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tag = await run(() => deletePage(deps, id));
    setLeaving(null);
    if (!tag) return;
    // The toast's Undo is the same history entry as ⌘Z: whichever comes first undoes it, and the
    // toast then says the page is back (round 2: after ⌘Z it still offered Undo).
    offerPageUndo(notify, pageEditor, tag, {
      message: t('page.notebook.deleted', { name }),
      undone: t('page.notebook.restored', { name }),
      key: `notebook-page:${id}`,
      undo: () => run(() => undoDeletePage(deps, tag)),
      onUndone: () => void shows(id).then((back) => back && setPicked(id)),
    });
  };

  const index = open ? rows.indexOf(open) : -1;
  return (
    <NotebookView
      blockId={block.id}
      pages={tabs}
      openId={open?.id ?? null}
      renaming={renaming}
      save={save}
      onSelect={(id) => setPicked(id)}
      onAdd={() => void add(true)}
      onRenameStart={(id) => {
        setPicked(id);
        setRenaming(id);
      }}
      onRename={(id, name, then) => {
        setRenaming(null);
        if (name !== null) void run(() => renamePage(deps, id, name));
        if (then === 'page') focusPage(id);
      }}
      onMove={(id, to) => void run(() => movePage(deps, block.id, id, to))}
      onDelete={(id) => void remove(id)}
      onFull={(id) => {
        const row = rows.find((r) => r.id === id);
        if (row) onOpen(row);
      }}
      onEnter={(id) => focusPage(id)}
    >
      {open && (
        <Notebook
          item={open}
          revisions={itemRows?.note_revisions ?? []}
          variant="embed"
          label={t('page.notebook.pageLabel', {
            name: pageName(open) ?? t('page.notebook.untitled'),
            n: index + 1,
            count: rows.length,
          })}
          onSaveState={setSave}
          onEditor={(ed) => {
            editor.current = ed ? { id: open.id, ed } : null;
            const want = focusFor.current;
            if (ed && want?.id === open.id) {
              focusFor.current = null;
              requestAnimationFrame(() => !ed.isDestroyed && ed.commands.focus(want.at));
            }
          }}
        />
      )}
    </NotebookView>
  );
}

// The library's undo (audit AU-4): ⌘Z and ⇧⌘Z (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) undo and redo the
// last library action, the same step its toast's Undo takes: a move to the Trash, a tag added or
// removed, a favorite, an archive, a pin, a read mark, a collection moved, a stack made. The toast's
// Undo and ⌘Z share this one stack, so a step is undone once whichever is used, and ⇧⌘Z redoes it.
//
// Who answers ⌘Z, most specific first:
// 1. A text field, the page's line editor and the notebook (their Tiptap history), the whiteboard
//    (Excalidraw's), the sketch pad, and any other control that used the key (defaultPrevented)
//    keep it for their own undo; the library never takes it from them. One exception: an empty
//    field marked data-library-undo (the tag field, cleared once its tag is added) has no typing
//    of its own to undo, so it passes ⌘Z on; so does a notebook page on a collection page whose
//    own history has no step for the key (handOnUndoKey: ProseMirror prevents the key's default in
//    its text either way, so a mark says the key is free, not defaultPrevented).
// 2. On a collection page, outside those, the page's edit stack (core/page/editor.ts) and this one
//    are one timeline: ⌘Z undoes whichever's newest step was done last, ⇧⌘Z redoes whichever's
//    step was undone last (UndoStack.undoAt and redoAt; a sync or a notification is not an edit,
//    so only the steps' own times count). CollectionPage shows its stack here (`watch`) and asks
//    `answerUndoKey` first.
// 3. Anywhere else (a card, the grid, the sidebar, the item overlay, nothing focused): this stack.
//    Other dialogs (Settings, a rule, a confirm), open menus, popups (a Radix popper) and a key in
//    the middle of an IME composition leave ⌘Z alone.
//
// A step undoes only what is still as the action left it: before it runs, `stillDone` reads the
// rows (another device, a sync or another action may have changed them since), and a step whose
// rows changed is dropped; its toast says so in its place. Undo and redo run one at a time, in the
// order pressed; a failed one stays on its list and says why.
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { useEffect } from 'react';
import { t } from '@/messages/t';
import type { NotifyOptions } from '@/ui/app/context';
import { organizeMessage } from './organize/errors';

export type Notify = (message: string, opts?: NotifyOptions | 'info' | 'error') => void;

/** One library action, as the stack keeps it. */
export interface UndoStep {
  /** Puts the library back as it was; throws when that failed. */
  undo(): Promise<unknown>;
  /** Does it again (⇧⌘Z); a step without it can't be redone. */
  redo?(): Promise<unknown>;
  /** Whether the rows still hold what the action wrote; false drops the step. */
  stillDone?(): Promise<boolean>;
  /** Whether the rows still hold what the undo wrote; false drops it from the redo list. */
  stillUndone?(): Promise<boolean>;
  /** Says it was dropped because its rows changed since (offerUndo: in its toast's place). */
  changed?(): void;
}

/** The page's edit stack, as far as this one needs it (core/page/editor.ts UndoStack). */
export interface WatchedStack {
  /** When its newest undoable edit was made (ms), or null. */
  readonly undoAt: number | null;
  /** When its newest redoable edit was undone (ms), or null. */
  readonly redoAt: number | null;
}

/** Where the checks read the rows as they are now: the account's local store. */
export type RowReader = Pick<Account['store'], 'row' | 'rowsOfItem'>;

type Direction = 'undo' | 'redo';

interface Entry {
  step: UndoStep;
  /** When it was done (or redone). */
  at: number;
  /** When it was undone. */
  undoneAt: number;
}

/** Fields, editors and popups with keys of their own (rule 1, rule 3). */
const OWN_UNDO = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[data-board]',
  '[data-notebook]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="combobox"]',
  // A popup (a Radix popover, select or suggestion list). Not every listbox: the grid, a page's
  // rows and strips are listboxes too, and keep the library's ⌘Z.
  '[data-radix-popper-content-wrapper]',
].join(', ');

/** Whether ⌘Z pressed on `target` is the library's to answer at all (rules 1 and 3). */
export function libraryKeyTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el || el === document.body || el === document.documentElement) return true;
  const own = el.closest(OWN_UNDO) ?? ((el as HTMLElement).isContentEditable ? el : null);
  if (own) {
    const field = el as HTMLInputElement;
    return el.matches('input[data-library-undo]') && field.value === '';
  }
  const dialog = el.closest('[role="dialog"], [role="alertdialog"]');
  return !dialog || dialog.hasAttribute('data-library-overlay');
}

/** Undo keys an editor handed on (rule 1). */
const handedOn = new WeakSet<Event>();

/**
 * An editor whose own history has no step for this ⌘Z (or ⇧⌘Z) hands it on to the page's stack
 * and this one (round 2 review, 2026-11-29: a notebook page just made by "Move into notebook" had
 * the caret, and ⌘Z did nothing). ProseMirror prevents the key's default in its text whether or
 * not it undid anything, so this mark, not defaultPrevented, says the key is free.
 */
export function handOnUndoKey(e: Event): void {
  handedOn.add(e);
}

/** Whether an editor handed this key on (handOnUndoKey). */
export function undoKeyHandedOn(e: Event): boolean {
  return handedOn.has(e);
}

/** ⌘Z or ⇧⌘Z (Ctrl on other systems; Ctrl+Y redoes), or null for any other key. */
export function undoKey(e: KeyboardEvent): Direction | null {
  if (e.altKey || !(e.metaKey || e.ctrlKey)) return null;
  // Mid-composition (an IME): the key is the composition's.
  if (e.isComposing || e.keyCode === 229) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}

const holds = async (check: (() => Promise<boolean>) | undefined) => {
  if (!check) return true;
  try {
    return await check();
  } catch {
    return false;
  }
};

export class LibraryUndo {
  private done: Entry[] = [];
  private undone: Entry[] = [];
  private page: WatchedStack | null = null;
  /** Undo and redo, one at a time in the order asked. */
  private chain: Promise<unknown> = Promise.resolve();
  private inFlight = 0;
  /** Grows with every new action: an undo that finished after one no longer offers its redo. */
  private generation = 0;
  private last = 0;
  /** The rows as they are now, for the steps' checks (SignedIn sets it); none: no checks. */
  reader: RowReader | null = null;

  constructor(
    readonly limit = 100,
    private readonly clock: () => number = Date.now,
  ) {}

  /** A time after every earlier one, so two steps never tie. */
  private now(): number {
    this.last = Math.max(this.last + 1, this.clock());
    return this.last;
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** Whether `step` is still there to undo (not undone by its toast or ⌘Z, nor dropped). */
  has(step: UndoStep): boolean {
    return this.done.some((e) => e.step === step);
  }

  /** Runs `fn` after the undo or redo in flight; at once (in this task) when none is. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    this.inFlight += 1;
    const next = this.inFlight === 1 ? fn() : this.chain.then(fn);
    // Counted down before the caller's own `await` goes on, so its next call starts at once.
    const settled = () => {
      this.inFlight -= 1;
    };
    next.then(settled, settled);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** A new action: it is the one ⌘Z undoes next, and nothing undone can be redone any more. */
  push(step: UndoStep): void {
    this.done.push({ step, at: this.now(), undoneAt: 0 });
    if (this.done.length > this.limit) this.done.shift();
    this.undone = [];
    this.generation += 1;
  }

  private async undoEntry(entry: Entry): Promise<boolean> {
    // Without a reader there is nothing to check (and the undo starts in this task).
    if (entry.step.stillDone && this.reader && !(await holds(entry.step.stillDone))) {
      // Changed since (another device, a sync, another action): dropped, and it says so (round 3
      // review: its toast's Undo did nothing and closed the toast).
      this.done = this.done.filter((e) => e !== entry);
      entry.step.changed?.();
      return false;
    }
    const at = this.done.indexOf(entry);
    if (at < 0) return false;
    this.done.splice(at, 1);
    const generation = this.generation;
    try {
      await entry.step.undo();
    } catch {
      // Still to undo: back where it was.
      this.done.splice(Math.min(at, this.done.length), 0, entry);
      return false;
    }
    if (entry.step.redo && this.generation === generation) {
      entry.undoneAt = this.now();
      this.undone.push(entry);
    }
    return true;
  }

  /**
   * Undoes `step` if it is still on the stack (the toast's Undo after ⌘Z took it does nothing).
   * Steps after it stay where they are. False when it was not there, had changed, or failed.
   */
  undoStep(step: UndoStep): Promise<boolean> {
    return this.serial(async () => {
      const entry = this.done.findLast((e) => e.step === step);
      return entry ? this.undoEntry(entry) : false;
    });
  }

  /** ⌘Z: the newest action. */
  undo(): Promise<boolean> {
    return this.serial(async () => {
      const entry = this.done.at(-1);
      return entry ? this.undoEntry(entry) : false;
    });
  }

  /** ⇧⌘Z: the action ⌘Z undid last. */
  redo(): Promise<boolean> {
    return this.serial(async () => {
      const entry = this.undone.at(-1);
      if (!entry?.step.redo) return false;
      this.undone.pop();
      if (entry.step.stillUndone && this.reader && !(await holds(entry.step.stillUndone)))
        return false;
      // On the stack before it runs: its toast's Undo, pressed at once, finds it, and an action
      // that lands meanwhile goes on top of it.
      entry.at = this.now();
      this.done.push(entry);
      try {
        await entry.step.redo();
      } catch {
        this.done = this.done.filter((e) => e !== entry);
        this.undone.push(entry);
        return false;
      }
      return true;
    });
  }

  /** A collection page's edit stack (rule 2); the returned function stops watching it. */
  watch(stack: WatchedStack): () => void {
    this.page = stack;
    return () => {
      if (this.page === stack) this.page = null;
    };
  }

  /** Whether this stack, not the page's, answers ⌘Z (or ⇧⌘Z) in `dir` (rule 2). */
  wants(dir: Direction): boolean {
    const mine = dir === 'undo' ? this.done.at(-1)?.at : this.undone.at(-1)?.undoneAt;
    if (mine === undefined) return false;
    const theirs = this.page ? (dir === 'undo' ? this.page.undoAt : this.page.redoAt) : null;
    return theirs === null || mine > theirs;
  }

  /** Whether this stack answers the key event: an undo key, on a target it may, its turn. */
  takes(e: KeyboardEvent): boolean {
    const handed = undoKeyHandedOn(e);
    if (e.defaultPrevented && !handed) return false;
    const dir = undoKey(e);
    return dir !== null && (handed || libraryKeyTarget(e.target)) && this.wants(dir);
  }

  clear(): void {
    this.done = [];
    this.undone = [];
    this.generation += 1;
  }
}

/** The signed-in library's stack (one per window; SignedIn clears it on sign-out). */
export const libraryUndo = new LibraryUndo();

/**
 * A check for `stillDone` or `stillUndone`: every row of `ids` is there and passes `test`. True
 * without a reader (tests that give none, nothing to read).
 */
export function rowsHold(
  entity: string,
  ids: readonly string[],
  test: (row: Row) => boolean,
  stack: LibraryUndo = libraryUndo,
): () => Promise<boolean> {
  return async () => {
    const reader = stack.reader;
    if (!reader) return true;
    for (const id of ids) {
      const row = await reader.row(entity, id);
      if (!row || !test(row)) return false;
    }
    return true;
  };
}

/** A check that the item's live tags include (or not) `norm`, by `tagNorm` of each row. */
export function tagHolds(
  itemId: string,
  norm: string,
  present: boolean,
  normOf: (tag: string) => string,
  stack: LibraryUndo = libraryUndo,
): () => Promise<boolean> {
  return async () => {
    const reader = stack.reader;
    if (!reader) return true;
    const rows = await reader.rowsOfItem('item_tags', itemId);
    const has = rows.some((r) => r.deleted_at == null && normOf(String(r.tag ?? '')) === norm);
    return has === present;
  };
}

/** A check that each item is (or, `member` false, is not) in the collection, by its live rows. */
export function memberHolds(
  itemIds: readonly string[],
  collectionId: string,
  member: boolean,
  stack: LibraryUndo = libraryUndo,
): () => Promise<boolean> {
  return async () => {
    const reader = stack.reader;
    if (!reader) return true;
    for (const id of itemIds) {
      const rows = await reader.rowsOfItem('item_collections', id);
      const has = rows.some((r) => r.deleted_at == null && r.collection_id === collectionId);
      if (has !== member) return false;
    }
    return true;
  };
}

/**
 * Answers ⌘Z or ⇧⌘Z from the library's stack when it is its turn (rules above): the key is used
 * (defaultPrevented) and true. The window's listener and a collection page's both call it, so the
 * first to hear the key answers it and the other leaves it.
 */
export function answerUndoKey(e: KeyboardEvent, stack: LibraryUndo = libraryUndo): boolean {
  if (!stack.takes(e)) return false;
  e.preventDefault();
  void (undoKey(e) === 'redo' ? stack.redo() : stack.undo());
  return true;
}

/** ⌘Z and ⇧⌘Z on window, for the library's stack (rules above); `reader` feeds its checks. */
export function useLibraryUndoKeys(
  reader: RowReader | null = null,
  stack: LibraryUndo = libraryUndo,
): void {
  useEffect(() => {
    stack.reader = reader;
    const onKey = (e: KeyboardEvent) => void answerUndoKey(e, stack);
    // Bubble phase: the editors' own handlers (Tiptap, Excalidraw, React's) ran and marked the key.
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stack.clear();
      stack.reader = null;
    };
  }, [reader, stack]);
}

export interface UndoableAction {
  /** What was done, for the toast ("Moved 2 items to Trash"). */
  message: string;
  /** Puts it back. */
  undo(): Promise<unknown>;
  /** Does it again. */
  redo?(): Promise<unknown>;
  /** What the toast says once it is undone; "Undone: <message>" when left out. */
  undone?: string;
  /** The toast's key (C6): the undo's toast replaces the action's. */
  key?: string;
  /** The toast's button; "Undo" when left out. */
  label?: string;
  /** No toast for the action itself (a tag added shows as its chip); ⌘Z still undoes it. */
  quiet?: boolean;
  /** Whether the rows still hold what the action wrote (rowsHold, tagHolds); else it is dropped. */
  stillDone?(): Promise<boolean>;
  /** Whether the rows still hold what the undo wrote, for ⇧⌘Z. */
  stillUndone?(): Promise<boolean>;
}

/** Toasts with Undo made without a key of their own, for theirs. */
let undoToasts = 0;

/**
 * Records a library action that is already done: it goes on the library's stack, and its toast
 * offers Undo, which takes the same step as ⌘Z. A failed undo or redo is shown in the toast line.
 */
export function offerUndo(
  notify: Notify,
  action: UndoableAction,
  stack: LibraryUndo = libraryUndo,
): UndoStep {
  // Every toast with Undo has a key, so the undo's toast takes its place, however it is undone
  // (round 2, 2026-11-29: a keyless one stayed, its Undo doing nothing, beside "Undone: …").
  const key = action.key ?? `undo:${(undoToasts += 1)}`;
  const show = () =>
    notify(action.message, {
      key,
      action: { label: action.label ?? t('undo.action'), run: () => void stack.undoStep(step) },
    });
  const failed = (e: unknown) => {
    notify(organizeMessage(e), 'error');
    throw e;
  };
  const step: UndoStep = {
    undo: () =>
      action
        .undo()
        .then(
          () => notify(action.undone ?? t('undo.undid', { action: action.message }), { key }),
          failed,
        ),
    changed: () => notify(t('undo.changed'), { key }),
  };
  if (action.stillDone) step.stillDone = action.stillDone;
  if (action.stillUndone) step.stillUndone = action.stillUndone;
  if (action.redo) {
    const redo = action.redo;
    step.redo = () => redo().then(show, failed);
  }
  stack.push(step);
  if (!action.quiet) show();
  return step;
}

// A page edit's toast with Undo (round 2, 2026-11-29: after ⌘Z undid "Move into notebook", its
// toast "Moved 46 lines into 7 pages" stayed and nothing said it was undone). The rule: a toast
// that offers Undo goes away, or says it was undone, when that step is undone, however it is.
// The edit is made with a tag (undoTag); the toast's Undo takes that history entry
// (PageEditor.undoTagged), and the page's history tells the toast when the entry is undone or
// redone by any way (the toast, ⌘Z, the page's undo and redo buttons): undone, the toast says so
// in its place with no Undo left to press; redone, it offers Undo again. The library's own
// actions do the same through offerUndo (ui/library/undo.ts).
import { uuid7 } from '@saver/extension/sync/hlc';
import type { PageEditor } from '@/core/page/editor';
import { t } from '@/messages/t';
import type { Notify } from '@/ui/library/undo';

/** A tag of its own for one edit, so the toast finds that edit and no other. */
export const undoTag = (kind: string): string => `${kind}:${uuid7()}`;

export interface PageUndoToast {
  /** What was done ("Moved 3 lines into a new notebook"). */
  message: string;
  /** What the toast says once it is undone; "Undone: <message>" when left out. */
  undone?: string;
  /** The toast's key; one of the tag's own when left out. */
  key?: string;
  /** The toast's Undo; `editor.undoTagged(tag)` when left out (a host chains it with its edits). */
  undo?(): Promise<unknown>;
  /** After the edit is undone, however (the restored page opens, say). */
  onUndone?(): void;
}

/**
 * Shows the toast of the edit made with `tag`, with Undo, and keeps it true to the history. An
 * edit that changed nothing has no step: the message shows alone. Returns whether Undo is offered.
 */
export function offerPageUndo(
  notify: Notify,
  editor: Pick<PageEditor, 'history' | 'undoTagged'>,
  tag: string,
  toast: PageUndoToast,
): boolean {
  const key = toast.key ?? `page-undo:${tag}`;
  const undo = toast.undo ?? (() => editor.undoTagged(tag));
  const show = () =>
    notify(toast.message, { key, action: { label: t('undo.action'), run: () => void undo() } });
  const watched = editor.history.watch(tag, (to) => {
    if (to === 'done') return show();
    notify(toast.undone ?? t('undo.undid', { action: toast.message }), { key });
    toast.onUndone?.();
  });
  if (!watched) {
    notify(toast.message, { key });
    return false;
  }
  show();
  return true;
}

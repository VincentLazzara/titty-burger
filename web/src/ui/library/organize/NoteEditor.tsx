// The note of an item in the overlay's details column (LIB-09, WP-10.25 R-29; Direction A): the
// notebook's compact editor on its own ruled paper sheet, "Your note", the most prominent block
// after the title, growing to fill the column; with the page editor's slash menu, toolbar and
// Markdown shortcuts, and "Open as notebook" to edit it full size. Every pause saves a revision in
// this browser ("Saved" means committed here). When two devices edited the note apart, both
// versions show and the user keeps one or combines them (TEST-18); nothing is dropped silently.
// `children` sits under the sheet (the note pass's "Tidied" line).
import type { Row } from '@saver/extension/sync/merge';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Notebook } from '@/ui/notebook/Notebook';

export function NoteEditor({
  item,
  revisions,
  onOpen,
  className,
  children,
}: {
  item: Row;
  revisions: Row[];
  /** Opens the note as a notebook in the overlay's main pane. */
  onOpen?(): void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={t('note.yours')}
      className={cn('flex min-h-[230px] flex-col gap-3', className)}
      data-note-editor-section=""
    >
      <Notebook item={item} revisions={revisions} variant="compact" onOpen={onOpen} />
      {children}
    </section>
  );
}

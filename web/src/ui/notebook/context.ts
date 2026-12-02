// What the notebook's pictures and sketches need from the notebook around them (WP-10.25): the
// item they belong to, its asset rows, and how to save a sketch. Node views render through
// portals inside the editor, so they read it as React context.
import type { Row } from '@saver/extension/sync/merge';
import { createContext, useContext } from 'react';
import type { SketchData } from '@/core/notes/sketch';

/** The alt text of a picture's and a sketch's Markdown line (R-32: `![Photo](…)`, `![Sketch](…)`). */
export const IMAGE_ALT = 'Photo';
export const SKETCH_ALT = 'Sketch';

export interface NotebookContextValue {
  itemId: string;
  /** The item's asset rows (the library's live index). */
  assets: readonly Row[] | undefined;
  readOnly: boolean;
  /** The bytes of one of the item's assets, or null when it is missing or unreadable. */
  blob(id: string): Promise<Blob | null>;
  /** Saves a finished sketch as new assets; resolves with their ids. */
  saveSketch(data: SketchData): Promise<{ png: string; data: string }>;
  /** Says something went wrong (a toast). */
  fail(message: string): void;
}

export const NotebookContext = createContext<NotebookContextValue | null>(null);

export function useNotebook(): NotebookContextValue {
  const value = useContext(NotebookContext);
  if (!value) throw new Error('useNotebook outside a notebook');
  return value;
}

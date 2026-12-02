// The effects editor's entry points (ADR-0021 §3): the version strip's "New effect" tile and its
// "Remake from these settings" call `open`; EffectsEditorHost (EffectsEditor.tsx, mounted once in
// the signed-in tab) listens and draws the sheet (WP-10.64). A module-level request rather than
// React state, so any surface can open it without threading a callback through the overlay.
import type { Row } from '@saver/extension/sync/merge';

export interface EditorRequest {
  item: Row;
  /** A version whose settings (edit_params) the editor starts from: Remake. */
  from?: Row;
  /** Each open is a new sheet, even for the same item. */
  key: number;
}

export interface EffectsEditor {
  available: boolean;
  /** Opens the editor on the item's picture; `from`: a version whose settings it starts from. */
  open(item: Row, from?: Row): void;
  close(): void;
  /** The open request, or null. */
  current(): EditorRequest | null;
  subscribe(listener: (request: EditorRequest | null) => void): () => void;
}

const listeners = new Set<(request: EditorRequest | null) => void>();
let request: EditorRequest | null = null;
let opened = 0;

function emit() {
  for (const l of listeners) l(request);
}

export const effectsEditor: EffectsEditor = {
  available: true,
  open(item, from) {
    request = { item, from, key: ++opened };
    emit();
  },
  close() {
    request = null;
    emit();
  },
  current: () => request,
  subscribe(listener) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

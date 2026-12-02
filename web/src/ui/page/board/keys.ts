// What a key pressed on a whiteboard does before Excalidraw sees it (review, 2026-11-29). The
// board's own keys: ⌘G puts the selection in a glass cell and ⇧⌘G takes it out (always the
// board's: never Excalidraw's cell-less grouping, never the browser's "find again"); N and C
// take the note and column tools. And the keys that would open a part of Excalidraw the board
// hides, which would then hold the focus where nobody can see it: ⌘F (its search, a hidden
// sidebar with a focused field), ⌥/ (its stats panel), ⌘/ and ⇧⌘P (its command palette), I, ⇧S
// and ⇧G (its eyedropper, a layer over the whole board), and ⌘⌫ (its "clear the canvas" dialog).
// They do nothing on the board. Keys typed into a text are never taken (BoardStage checks first).

export type BoardKey = 'group' | 'ungroup' | 'note' | 'column' | 'swallow';

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

export function boardKey(e: Key): BoardKey | null {
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (mod && !e.altKey) {
    if (key === 'g') return e.shiftKey ? 'ungroup' : 'group';
    if (key === 'f') return 'swallow';
    if (e.code === 'Slash' || key === '/' || (e.shiftKey && key === 'p')) return 'swallow';
    if (e.key === 'Backspace' || e.key === 'Delete') return 'swallow';
    return null;
  }
  if (e.altKey && !mod) return e.code === 'Slash' ? 'swallow' : null;
  if (mod) return null;
  if (e.shiftKey) return key === 's' || key === 'g' ? 'swallow' : null;
  if (e.key === 'i') return 'swallow';
  if (key === 'n') return 'note';
  if (key === 'c') return 'column';
  return null;
}

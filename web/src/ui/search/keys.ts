// The keys that go to the sidebar search (R-06): ⌘K (Ctrl+K) from anywhere, even a text field,
// unless something under the focus used it first (the page editor makes a link with ⌘K); `/`
// only when no text field, dialog or notebook has the focus.

const TEXT = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';
const AWAY = '[role="dialog"], [role="alertdialog"], [data-notebook]';

export function isSearchKey(e: KeyboardEvent): 'mod-k' | 'slash' | null {
  if (e.defaultPrevented || e.altKey) return null;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') return 'mod-k';
  if (e.key !== '/' || e.metaKey || e.ctrlKey) return null;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(TEXT) || target?.closest(AWAY)) return null;
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return null;
  return 'slash';
}

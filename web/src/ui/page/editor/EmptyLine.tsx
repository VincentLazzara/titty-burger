// The line an empty tab of a collection page shows (WP-10.15; Craft's and Notion's empty page): a
// faint "Start writing, or type / for blocks". A click or Return starts a text block there; a
// key typed on it starts one with that key typed, so "/" opens the slash menu at once.
import { t } from '@/messages/t';
import { placeAt, usePage } from '../context';
import { requestFocus } from './focus';

export function EmptyLine() {
  const ctx = usePage();
  const start = async (typed?: string) => {
    // No block of the tab shows here, so there is no neighbour to go by: first in the tab (blocks
    // shown on every tab draw apart, so where they are stored does not move it).
    const id = await ctx.insert('text-body', placeAt(ctx.blocks, ctx.activeTabId, 0));
    if (!id) return;
    // The caret goes after what was typed, not to the start where a new block puts it.
    ctx.clearFresh();
    requestFocus(id, 'end', typed);
  };
  return (
    <button
      type="button"
      className="page-empty-line"
      data-empty-line=""
      onClick={() => void start()}
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key.length === 1 && e.key !== ' ') {
          e.preventDefault();
          // The key is text, not one of the library's single-key shortcuts (e, f, p, t…).
          e.stopPropagation();
          void start(e.key);
        }
      }}
    >
      {t('page.text.emptyLine')}
    </button>
  );
}

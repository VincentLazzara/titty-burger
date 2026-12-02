// "Move to" in a card's context menu on a collection page (WP-10.15, ADR-0013 §3: "the context
// menu has 'Move to row'"): the selected items go last in a row of the tab, back to "Everything
// else", or into one of the page's subcollections (user feedback 2026-11-17: "Instead of new row
// … add to subcollection (if any) for example bathroom"; "New row" left the menu). Notes can also
// go into a notebook of the tab as its last pages (2026-11-29, core/page/notebook.ts).
import { Rows3 } from 'lucide-react';
import { ContextMenu as C } from 'radix-ui';
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { ContextMenuItem, ContextMenuSeparator } from '@/ui/kit/menu';
import { isNotebook, isPageItem, notebookPages } from '@/core/page/notebook';
import { moveIntoSubcollection } from './move_into';
import { notebookTitle } from './MoveIntoNotebook';
import { REST } from './controller';
import { usePage } from './context';

export function MoveToRowItems({ ids }: { ids: string[] }) {
  const ctx = usePage();
  const { containers, run, collectionId } = ctx;
  const app = useApp();
  if (!ids.length) return null;
  const subs: Row[] = app.library.index.hierarchy.children(collectionId);
  const moving = new Set(ids);
  const moveTo = (id: string) => {
    // "Everything else" may be on another tab (core/page/tabs.ts): its order is the page's.
    const items = containers.find((c) => c.id === id)?.items ?? (id === REST ? ctx.page.rest : []);
    const order = items.filter((i) => !moving.has(i.id)).map((i) => i.id);
    void run((ed) =>
      ed.moveItems(ids, { block: id === REST ? null : id, index: order.length }, order),
    );
  };
  const rows = containers.filter((c) => c.id !== REST);
  // Only notes become a notebook's pages.
  const notes = ids.every((id) => {
    const item = app.library.index.byId.get(id);
    return item != null && isPageItem(item);
  });
  const notebooks = notes ? ctx.blocks.filter(isNotebook) : [];
  const intoNotebook = (id: string) => {
    const order = notebookPages(ctx.page, id)
      .filter((i) => !moving.has(i.id))
      .map((i) => i.id);
    void run((ed) => ed.moveItems(ids, { block: id, index: order.length }, order));
  };
  return (
    <>
      <C.Sub>
        <C.SubTrigger className="relative flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-ink/6 data-[state=open]:bg-ink/6 [&_svg]:size-4 [&_svg]:text-muted">
          <Rows3 />
          {t('page.moveTo')}
        </C.SubTrigger>
        <C.Portal>
          <C.SubContent className="pop-in z-[60] max-h-[320px] min-w-[200px] overflow-y-auto rounded-xl border border-line/70 bg-surface p-1.5 text-[13px] text-ink shadow-(--panel-shadow)">
            {rows.map((c) => (
              <ContextMenuItem key={c.id} onSelect={() => moveTo(c.id)}>
                {(typeof c.block?.props.title === 'string' && c.block.props.title) ||
                  t('page.row.untitled')}
              </ContextMenuItem>
            ))}
            {rows.length > 0 && <ContextMenuSeparator />}
            {notebooks.length > 0 && (
              <>
                <C.Label className="px-2.5 py-1 text-[12px] text-muted">
                  {t('page.moveTo.notebooks')}
                </C.Label>
                {notebooks.map((b) => (
                  <ContextMenuItem
                    key={b.id}
                    data-move-to-notebook={b.id}
                    onSelect={() => intoNotebook(b.id)}
                  >
                    {notebookTitle(ctx.page, b)}
                  </ContextMenuItem>
                ))}
                <ContextMenuSeparator />
              </>
            )}
            <ContextMenuItem onSelect={() => moveTo(REST)}>{t('page.rest.title')}</ContextMenuItem>
            {subs.length > 0 && (
              <>
                <ContextMenuSeparator />
                <C.Label className="px-2.5 py-1 text-[12px] text-muted">
                  {t('page.moveTo.subcollections')}
                </C.Label>
                {subs.map((c) => (
                  <ContextMenuItem
                    key={c.id}
                    data-move-into={c.id}
                    onSelect={() => void moveIntoSubcollection(app, ids, collectionId, c.id)}
                  >
                    {c.name as string}
                  </ContextMenuItem>
                ))}
              </>
            )}
          </C.SubContent>
        </C.Portal>
      </C.Sub>
      <ContextMenuSeparator />
    </>
  );
}

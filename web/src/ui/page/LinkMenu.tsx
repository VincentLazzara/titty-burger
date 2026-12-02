// A collection page's card menu, for nested collections (ADR-0018 §5): on a featured link,
// "Remove from page" (the link goes; the item stays in its collection, never in Trash) and "Open
// in Bathroom"; on any page with ancestors, "Feature on ▸" each ancestor (a link, no membership).
import { ArrowUpRight, Pin, PinOff } from 'lucide-react';
import { ContextMenu as C } from 'radix-ui';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { ContextMenuItem, ContextMenuSeparator } from '@/ui/kit/menu';
import { usePage } from './context';
import { useNest } from './nest_context';
import { offerPageUndo, undoTag } from './undo_toast';

export function LinkMenuItems({ ids }: { ids: string[] }) {
  const { collectionId, run, collection } = usePage();
  const { links } = useNest();
  const { library, notify } = useApp();
  const { index } = library;
  const linked = ids.filter((id) => links.has(id));
  const ancestors = index.hierarchy.ancestors(collectionId);
  const home = linked.length === 1 && ids.length === 1 ? links.get(linked[0])!.homeId : null;
  const homeName = home ? (index.collectionById.get(home)?.name as string) : null;
  const pageName = (collection?.name as string | undefined) ?? '';
  const featurable = ids.filter((id) => !links.has(id));
  if (!linked.length && !(ancestors.length && featurable.length)) return null;
  return (
    <>
      {linked.length > 0 && (
        <ContextMenuItem
          icon={<PinOff />}
          onSelect={() => {
            // Undo in the toast and on ⌘Z; undone either way, the toast says so (round 2).
            const tag = undoTag('unfeature');
            void run(async (ed) => {
              await ed.transaction((tx) => tx.unfeatureItems(collectionId, linked), tag);
              offerPageUndo(notify, ed, tag, {
                message: t('page.link.removed', { count: linked.length, name: pageName }),
                undo: () => run((e) => e.undoTagged(tag)),
              });
            });
          }}
        >
          {t('page.link.remove')}
        </ContextMenuItem>
      )}
      {home && homeName && (
        <ContextMenuItem
          icon={<ArrowUpRight />}
          onSelect={() => (location.hash = `#/c/${encodeURIComponent(home)}`)}
        >
          {t('page.link.open', { name: homeName })}
        </ContextMenuItem>
      )}
      {ancestors.length > 0 && featurable.length > 0 && (
        <C.Sub>
          <C.SubTrigger className="relative flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-ink/6 data-[state=open]:bg-ink/6 [&_svg]:size-4 [&_svg]:text-muted">
            <Pin />
            {t('page.link.featureOn')}
          </C.SubTrigger>
          <C.Portal>
            <C.SubContent className="pop-in z-[60] max-h-[320px] min-w-[196px] overflow-y-auto rounded-xl border border-line/70 bg-surface p-1.5 text-[13px] text-ink shadow-(--panel-shadow)">
              {ancestors.map((a) => {
                const name = index.collectionById.get(a)?.name as string;
                return (
                  <ContextMenuItem
                    key={a}
                    onSelect={() => {
                      const tag = undoTag('feature');
                      void run(async (ed) => {
                        await ed.transaction((tx) => tx.featureItems(a, featurable), tag);
                        offerPageUndo(notify, ed, tag, {
                          message: t('page.link.featured', { count: featurable.length, name }),
                          undo: () => run((e) => e.undoTagged(tag)),
                        });
                      });
                    }}
                  >
                    {name}
                  </ContextMenuItem>
                );
              })}
            </C.SubContent>
          </C.Portal>
        </C.Sub>
      )}
      <ContextMenuSeparator />
    </>
  );
}

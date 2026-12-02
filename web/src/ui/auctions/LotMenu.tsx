// The quick actions a lot adds to the cards' context menu on Auctions (WP-10.37, feedback B1: "i
// should be able to have right click menu for quick actions"): open the listing on its site, and
// set its priority tier (S, A, B, C) or take it off the list. Open, Add to collection and Move to
// Trash (with Undo) come from the library's menu around them.
import type { Row } from '@saver/extension/sync/merge';
import { Check, ChevronRight, ExternalLink, ListOrdered } from 'lucide-react';
import { ContextMenu as C } from 'radix-ui';
import { TIERS, type Tier } from '@/core/plan';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { TIER_HEX, usePlanEditor } from '@/ui/content/TierPicker';
import { ContextMenuItem, ItemBody } from '@/ui/kit/menu';
import { act } from '@/ui/library/organize/errors';

const listing = (item: Row): string | null => {
  const url = item.source_url;
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
};

export function LotMenuItems({ item, tier }: { item: Row; tier: Tier | null }) {
  const { notify } = useApp();
  const plan = usePlanEditor();
  const url = listing(item);
  const set = (next: Tier | null) => void act(notify, () => plan.setTier(item.id, next));
  return (
    <>
      {url && (
        <ContextMenuItem
          onSelect={() => void window.open(url, '_blank', 'noopener,noreferrer')}
          icon={<ExternalLink />}
        >
          {t('auctions.menu.openListing')}
        </ContextMenuItem>
      )}
      <C.Sub>
        <C.SubTrigger className="relative flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-ink/6 data-[state=open]:bg-ink/6 [&_svg]:size-4 [&_svg]:text-muted">
          <ItemBody icon={<ListOrdered />}>
            <span className="min-w-0 flex-1 truncate">{t('auctions.menu.priority')}</span>
          </ItemBody>
          <ChevronRight className="-mr-1" aria-hidden />
        </C.SubTrigger>
        <C.Portal>
          <C.SubContent className="pop-in z-[60] min-w-[196px] rounded-xl border border-line/70 bg-surface p-1.5 text-[13px] text-ink shadow-(--panel-shadow)">
            {TIERS.map((x) => (
              <ContextMenuItem
                key={x}
                data-tier={x}
                onSelect={() => set(x)}
                icon={
                  <span aria-hidden className="lot-menu-tier" style={{ background: TIER_HEX[x] }}>
                    {x}
                  </span>
                }
                data-current={tier === x ? '' : undefined}
              >
                <span className="min-w-0 flex-1 truncate">{t('plan.setTier', { tier: x })}</span>
                {tier === x && <Check className="ml-auto text-accent!" aria-hidden />}
              </ContextMenuItem>
            ))}
            {tier && (
              <ContextMenuItem onSelect={() => set(null)}>{t('plan.clearTier')}</ContextMenuItem>
            )}
          </C.SubContent>
        </C.Portal>
      </C.Sub>
    </>
  );
}

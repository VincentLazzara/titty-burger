// The blocks a page with tabs shows on every tab ("Show on every tab" in a block's menu; the user,
// 2026-11-29: "Would like to have whiteboard be pinned ... choose ones to have frozen"): above the
// tab's own blocks, in page order (core/page/tabs.ts), each with its menu but no handle, since its
// place is in its own tab. One group on every tab, so switching tabs keeps it, and a whiteboard
// in it, as it was.
import { t } from '@/messages/t';
import { BlockShell } from './BlockList';
import { usePage } from './context';

export function FrozenBlocks() {
  const { tabs } = usePage();
  if (!tabs.frozen.length) return null;
  return (
    <div className="page-blocks page-frozen" role="group" aria-label={t('page.frozen.label')}>
      {tabs.frozen.map((b, i) => (
        <BlockShell key={b.id} block={b} index={i} frozen />
      ))}
    </div>
  );
}

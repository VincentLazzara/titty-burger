// The synced rows Auctions reads besides the library: plan entries, tracked auctions and their lots.
import type { Row } from '@saver/extension/sync/merge';
import { useLive } from '@/data/live';
import { useApp } from '@/ui/app/context';

export function useEntityRows(entity: 'plan_entries' | 'auctions' | 'auction_lots'): Row[] {
  const { account } = useApp();
  return useLive(() => account.store.rows(entity), [account, entity], [] as Row[]);
}

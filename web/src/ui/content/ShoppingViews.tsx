// Auctions (SHOP-10) and the priority list (SHOP-12) live in `ui/auctions/` since WP-10.26: one
// view by priority (WP-10.37). These names stay for the callers that import them from here.
import { AuctionsView } from '@/ui/auctions/AuctionsView';

export { AuctionsView } from '@/ui/auctions/AuctionsView';
export { LotRow } from '@/ui/auctions/LotRow';
export { MaxBid } from '@/ui/auctions/MaxBid';

/** The priority list: Auctions, which is in priority order (`#/plan` leads there). */
export function PlanView() {
  return <AuctionsView />;
}

// The Auctions badge (R-37): the open saved lots ending within 24 h, in the color of the most
// urgent one; hidden at zero. From WP-10.26's `useEndingSoon` (C14).
import { useEndingSoon } from '@/ui/auctions/useEndingSoon';

export interface Badge {
  count: number;
  level: string;
}

export const useAuctionBadge: () => Badge = useEndingSoon;

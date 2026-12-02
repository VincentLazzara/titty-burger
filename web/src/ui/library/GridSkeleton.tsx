// What the library shows while its items are read (feedback 2026-11-17: "better loading
// screens"): quiet placeholder cards in the masonry's columns, not an empty page. It waits a
// moment before it shows, so a fast read never flashes it; the shimmer stops under reduced motion.
import { useEffect, useState } from 'react';
import { t } from '@/messages/t';

/** Card heights that read as a masonry, repeated. */
const HEIGHTS = [220, 300, 180, 260, 340, 200, 280, 240, 190, 320, 230, 270];

export function GridSkeleton({ delay = 150, count = 18 }: { delay?: number; count?: number }) {
  const [shown, setShown] = useState(delay <= 0);
  useEffect(() => {
    if (shown) return;
    const id = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(id);
  }, [delay, shown]);
  if (!shown) return null;
  return (
    <div
      className="grid-skeleton"
      role="status"
      aria-live="polite"
      aria-label={t('library.loading')}
      data-grid-skeleton=""
    >
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="grid-skeleton__card"
          style={{ height: HEIGHTS[i % HEIGHTS.length], animationDelay: `${(i % 6) * 90}ms` }}
        />
      ))}
    </div>
  );
}

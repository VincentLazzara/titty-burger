// A short row's lone card as a feature card (review 2026-11-29; the user's "Projects" row of one
// portrait photo): layouts.ts fillLine gives it the row's width and its picture's own width
// (Box.mw); ItemField draws the tile at that width, whole and uncropped, and these words beside
// it: the item's name, where it came from and when it was saved. The tile stays the card's one
// control (it opens the item, drags, selects); the words repeat what it is, so they are hidden
// from assistive technology and take no pointer.
import type { Row } from '@saver/extension/sync/merge';
import { timeOf } from '@/core/scope';
import { noteSnippet } from '@/ui/faces';
import { formatDate, siteName, sourceLine } from '@/ui/library/format';
import { t } from '@/messages/t';
import { tileTitle } from './Tile';
import '@/styles/page_feature.css';

export function FeatureWords({ item, height }: { item: Row; height: number }) {
  const title = tileTitle(item);
  const site = siteName(item);
  const source = sourceLine(item);
  // The note the tile would show in its glass strip, here instead, unless it only says the name.
  const note = noteSnippet(item);
  const at = timeOf(item.created_at);
  const meta = [site ?? t(`type.${item.type as string}`), at != null ? formatDate(at) : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="page-feature-words" aria-hidden style={{ maxHeight: height }}>
      <span className="page-feature-title">{title}</span>
      {source && source !== title && source !== site && (
        <span className="page-feature-source">{source}</span>
      )}
      {note && note !== title && <span className="page-feature-note">{note}</span>}
      {meta && <span className="page-feature-meta">{meta}</span>}
    </div>
  );
}

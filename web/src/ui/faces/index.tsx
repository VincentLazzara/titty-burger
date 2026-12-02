// Card faces (C11, WP-10.22; 07 §4.5): the face components, their layouts and heights, and the
// one body that picks a face's component for a layout. Card.tsx (the library) and Tile.tsx
// (collection pages) frame them; their heights come from layout.ts before anything loads.
import type { Row } from '@saver/extension/sync/merge';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { CatalogCaption, Plate } from './Catalog';
import { EditorialFace, EditorialProductFace } from './Editorial';
import { CATALOG, catalogLayout, SNIPPET, type FaceLayout } from './layout';
import { TicketFace } from './Lot';
import { useLot } from './LotChip';
import { NoteSnippet } from './NoteSnippet';
import { KindFace } from './Kind';
import { JournalFace, NotepadFace, StickyFace } from './Paper';
import { PictureFace, PolaroidFace, PostcardFace, SlowPolaroidFace } from './Picture';
import { PlacardBack, PlacardFace } from './Placard';
import { SiteFace } from './Site';

export * from './ids';
export * from './layout';
export {
  CatalogCaption,
  CatalogPrice,
  catalogMeta,
  catalogPrice,
  Plate,
  timeLeft,
} from './Catalog';
export type { CatalogPriceValue } from './Catalog';
export { HouseDot, LotChip, useLot } from './LotChip';
export { NoteSnippet } from './NoteSnippet';
export { FileGlyph, FacePicture, PlayMark, lightPicture, luminance, tintOf } from './Picture';
export { PlacardBack, PlacardCaption, PlacardFace } from './Placard';
export { SiteFace } from './Site';
export * from './site_layout';
export * from './kind_layout';
export { KindFace } from './Kind';
export { JournalFace, NotepadFace, PaperClip, StickyFace } from './Paper';
export { EditorialFace, EditorialProductFace } from './Editorial';
export { TicketFace } from './Lot';
export { PictureFace, PolaroidFace, PostcardFace, SlowPolaroidFace } from './Picture';
export {
  SAVED_DATE,
  SavedDateCaption,
  finePointer,
  reducedMotion,
  useSavedDate,
} from './SavedDate';
export { noteSnippet, noteLines, stickyColor, stickyTilt } from './text';

/**
 * The frame a face sits in: a card, a catalog card, or nothing (a sticky note is its own). A card
 * frame keeps the radius, the clip and the shadow and paints no ground: the face covers it and
 * paints its own (faces.css), so no ground shows as a hairline round the face's antialiased edge
 * when the card sits between pixels (V1e, round 3). A catalog card's frame is its ground: its
 * plate sits inset in it.
 */
export function frameClass(layout: FaceLayout): string {
  switch (layout.face) {
    case 'catalog':
    case 'countdown':
    case 'ticket':
      return 'catalog-frame overflow-hidden bg-surface shadow-(--catalog-edge) rounded-[calc(var(--radius-card)*1.6)]';
    case 'sticky':
      return 'face-bare';
    default:
      return 'overflow-hidden shadow-(--card-shadow) rounded-(--radius-card)';
  }
}

/** A catalog card's body: the plate (with the card's corner controls on it) and its caption. */
export function CatalogBody({
  item,
  layout,
  width,
  corners,
}: {
  item: Row;
  layout: FaceLayout;
  width: number;
  corners?: ReactNode;
}) {
  const { nameLines } = catalogLayout(width);
  return (
    <div data-face-body={layout.face} className="flex size-full flex-col">
      <div
        className="catalog-plate relative shrink-0 overflow-hidden"
        style={{ margin: `${CATALOG.inset}px ${CATALOG.inset}px 0`, height: layout.pic }}
      >
        <Plate item={item} />
        {layout.face === 'countdown' && <UrgencyRing item={item} />}
        {corners}
      </div>
      <CatalogCaption
        item={item}
        nameLines={nameLines}
        countdown={layout.face === 'countdown'}
        className="px-2.5"
        style={{ paddingTop: CATALOG.captionTop }}
      />
      {layout.snippet && (
        <NoteSnippet
          snippet={layout.snippet}
          className="px-2.5"
          style={{ marginTop: 2, height: SNIPPET.line }}
        />
      )}
    </div>
  );
}

/** The last ten minutes of a lot: a 2 px ring inside its plate in the urgency color (R-36). */
function UrgencyRing({ item }: { item: Row }) {
  const { level } = useLot(item);
  if (level !== 'now') return null;
  return (
    <span
      aria-hidden
      data-urgency-ring=""
      className="face-urgency-ring pointer-events-none absolute inset-0 rounded-[inherit]"
    />
  );
}

/** The body of a face for its layout (catalog faces need CatalogBody for their corners). */
export function FaceBody({
  item,
  layout,
  width,
}: {
  item: Row;
  layout: FaceLayout;
  width: number;
}) {
  switch (layout.face) {
    case 'site':
      return <SiteFace item={item} layout={layout} />;
    case 'reading':
    case 'book':
    case 'poster':
    case 'recipe':
      return <KindFace item={item} layout={layout} />;
    case 'notepad':
      return <NotepadFace item={item} layout={layout} />;
    case 'journal':
      return <JournalFace item={item} layout={layout} />;
    case 'sticky':
      return <StickyFace item={item} layout={layout} />;
    case 'editorial':
      return layout.kind === 'product' ? (
        <EditorialProductFace item={item} layout={layout} />
      ) : (
        <EditorialFace item={item} layout={layout} />
      );
    case 'polaroid':
      return <PolaroidFace item={item} layout={layout} />;
    case 'slow_polaroid':
      return <SlowPolaroidFace item={item} layout={layout} />;
    case 'postcard':
      return <PostcardFace item={item} layout={layout} />;
    case 'ticket':
      return <TicketFace item={item} layout={layout} />;
    case 'catalog':
    case 'countdown':
      return <CatalogBody item={item} layout={layout} width={width} />;
    case 'placard':
      return layout.caption ? (
        <PictureFace item={item} layout={layout} />
      ) : (
        <PlacardFace item={item} layout={layout} />
      );
    default:
      return <PictureFace item={item} layout={layout} />;
  }
}

/**
 * A face that flips (R-22): the front and, once asked, the back, turning 500 ms on its Y axis
 * (`--ease-out`), or crossfading in 120 ms with reduced motion.
 */
export function Flip({
  flipped,
  everFlipped,
  fade,
  front,
  back,
}: {
  flipped: boolean;
  everFlipped: boolean;
  fade: boolean;
  front: ReactNode;
  back: ReactNode;
}) {
  return (
    <div
      className="face-flip size-full"
      data-flipped={flipped ? '' : undefined}
      data-motion={fade ? 'fade' : 'turn'}
    >
      <div className="face-flipper relative size-full">
        <div className={cn('face-side face-front')} aria-hidden={flipped || undefined}>
          {front}
        </div>
        {everFlipped && (
          <div className="face-side face-back" aria-hidden={!flipped || undefined}>
            {back}
          </div>
        )}
      </div>
    </div>
  );
}

export { PlacardBack as FaceBack };

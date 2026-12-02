// Editorial faces (collections, 07 §4.5): a pull quote (ideas, notes, pages: a large Newsreader
// quote mark, 18 px serif text, a mono attribution) and the editorial product (the picture on its
// plate, the name in Newsreader, BRAND — CATEGORY and the price in mono, an accent rule). After
// opensourceui.in's editorial-quote-card and denim-product-editorial-card (MIT, © 2026 Bidyut
// Kundu), on Saver tokens.
import type { Row } from '@saver/extension/sync/merge';
import { useApp } from '@/ui/app/context';
import { listingValues } from '@/ui/library/listing';
import { CatalogPrice, catalogPrice, catalogMeta } from './Catalog';
import { EDITORIAL, EDITORIAL_PRODUCT, PLACARD, SNIPPET, type FaceLayout } from './layout';
import { NoteSnippet } from './NoteSnippet';
import { FacePicture } from './Picture';

export function EditorialFace({ layout }: { item: Row; layout: FaceLayout }) {
  const E = EDITORIAL;
  return (
    <div
      data-face-body="editorial"
      className="face-editorial flex size-full flex-col text-left"
      style={{ padding: `${E.pad}px ${E.pad}px 0` }}
    >
      <span
        aria-hidden
        className="face-editorial-mark block shrink-0 overflow-hidden font-display text-[64px] leading-[56px]"
        style={{ height: E.mark }}
      >
        {'“'}
      </span>
      <blockquote
        className="shrink-0 font-display text-[18px] leading-[26px] tracking-[-0.005em] break-words"
        style={{
          marginTop: E.markGap,
          height: layout.titleLines * E.line,
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: layout.titleLines,
          overflow: 'hidden',
        }}
      >
        {layout.title}
      </blockquote>
      {layout.meta && (
        <div
          className="face-editorial-attr shrink-0 truncate font-mono text-[10px] leading-[14px] tracking-[0.16em] uppercase"
          style={{ marginTop: E.attrGap, height: E.attr }}
        >
          {`— ${layout.meta}`}
        </div>
      )}
      {layout.snippet && (
        <NoteSnippet snippet={layout.snippet} style={{ marginTop: PLACARD.noteGap }} />
      )}
    </div>
  );
}

export function EditorialProductFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const E = EDITORIAL_PRODUCT;
  const { library } = useApp();
  const product = library.products.get(item.id);
  const auction = library.auctions.get(item.id);
  const v = listingValues(item, product, auction);
  return (
    <div data-face-body="editorial" className="flex size-full flex-col bg-surface">
      <FacePicture
        item={item}
        layout={layout}
        className="face-editorial-plate shrink-0 rounded-none!"
        style={{ height: layout.pic }}
      />
      <div className="min-h-0 flex-1 text-left" style={{ padding: `${E.pad}px ${E.pad}px 0` }}>
        <div
          className="font-display text-[18px] leading-6 tracking-[-0.01em] break-words text-ink"
          style={{
            height: layout.titleLines * E.name,
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: layout.titleLines,
            overflow: 'hidden',
          }}
        >
          {layout.title}
        </div>
        <div
          className="truncate font-mono text-[10px] leading-[14px] tracking-[0.14em] text-muted uppercase"
          style={{ marginTop: E.metaGap, height: E.meta }}
        >
          {catalogMeta(item, product, auction).replace(' · ', ' — ')}
        </div>
        <div className="flex items-center" style={{ height: E.rule }}>
          <span aria-hidden className="face-accent-rule block h-0.5 w-7 rounded-full" />
        </div>
        <div className="flex items-center" style={{ height: E.price }}>
          <CatalogPrice price={catalogPrice(v)} className="font-mono text-[13px] leading-[18px]" />
        </div>
        {layout.snippet && (
          <NoteSnippet
            snippet={layout.snippet}
            style={{ marginTop: E.noteGap, height: SNIPPET.line }}
          />
        )}
      </div>
    </div>
  );
}

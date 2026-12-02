// One small print of an item, as piles and collection cards show their members: the picture, a
// product's catalog face, or the opening words on paper.
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';
import { CatalogFace, cardKind } from '@/ui/library/Card';
import { excerpt } from '@/ui/library/format';
import { AssetImage, cardAsset } from '@/ui/library/media';

export function Print({ item, assets }: { item: Row; assets: Map<string, Row[]> }) {
  if (cardKind(item) === 'listing')
    return (
      <div className="catalog-frame relative size-full">
        <div className="catalog-plate absolute inset-0 rounded-none!">
          <CatalogFace item={item} compact />
        </div>
      </div>
    );
  const asset = cardAsset(item, assets.get(item.id));
  if (asset && cardKind(item) !== 'paper')
    return <AssetImage asset={asset} alt="" className="size-full" />;
  return (
    <div className="print-paper flex size-full items-center justify-center p-3 text-center">
      <span className="font-display line-clamp-4 text-[12.5px] leading-snug">
        {excerpt(item.body_md ?? item.title, 110) || t('card.untitled')}
      </span>
    </div>
  );
}

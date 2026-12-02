// A link to a subcollection on a collection page (WP-10.15, ADR-0013 §3 `link.collection`): a card
// with the collection's prints fanned behind its cover, its name and how many items it holds; it
// opens the collection. A link whose collection is gone says so; a new link asks which one.
import type { Row } from '@saver/extension/sync/merge';
import { ArrowUpRight, FolderOpen } from 'lucide-react';
import { inkFor } from '@/lib/hue';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/ui/kit/menu';
import { cardKind } from '@/ui/library/Card';
import { collectionMembers } from '@/ui/library/counts';
import { collectionCover } from '@/ui/library/cover';
import { excerpt } from '@/ui/library/format';
import { AssetImage, cardAsset } from '@/ui/library/media';
import { usePage } from '../context';
import type { BlockProps } from './registry';

export function LinkBlock({ block }: BlockProps) {
  const { library, prefs, calendar } = useApp();
  const { collectionId, run } = usePage();
  const target = typeof block.props.collection === 'string' ? block.props.collection : null;
  const collection = target ? library.index.collectionById.get(target) : undefined;
  if (!target) {
    const choices = library.index.children(collectionId);
    return (
      <div data-block-kind="link" className="page-link-card page-link-empty">
        <FolderOpen className="size-5 text-muted" aria-hidden />
        <span className="flex-1 text-[13.5px] text-muted">{t('page.link.choose')}</span>
        <Menu>
          <MenuTrigger asChild>
            <Button size="sm" variant="secondary" disabled={!choices.length}>
              {choices.length ? t('page.link.pick') : t('page.insert.noSubcollections')}
            </Button>
          </MenuTrigger>
          <MenuContent align="end">
            {choices.map((c) => (
              <MenuItem
                key={c.id}
                onSelect={() => void run((ed) => ed.updateBlock(block.id, { collection: c.id }))}
              >
                {c.name as string}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>
    );
  }
  if (!collection) {
    return (
      <div data-block-kind="link" className="page-link-card page-link-empty">
        <FolderOpen className="size-5 text-muted" aria-hidden />
        <span className="text-[13.5px] text-muted">{t('page.link.gone')}</span>
      </div>
    );
  }
  const members = collectionMembers(library.index, calendar).get(collection.id) ?? [];
  const cover = collectionCover(
    library.index,
    library.assets,
    collection.id,
    prefs.collections[collection.id]?.cover,
  );
  const prints = members.slice(0, 3);
  const color = prefs.collections[collection.id]?.accent ?? inkFor(collection.name as string);
  return (
    <a
      data-block-kind="link"
      href={`#/c/${encodeURIComponent(collection.id)}`}
      className="page-link-card group/link"
      draggable={false}
    >
      <span className="page-link-art" aria-hidden>
        {(cover ? prints.slice(0, 2) : prints.slice(1, 3)).map((p, i) => (
          <span key={p.id} className="page-link-print" data-n={i}>
            <Print item={p} assets={library.assets} />
          </span>
        ))}
        <span className="page-link-print page-link-top">
          {cover ? (
            <AssetImage asset={cover} alt="" className="size-full" />
          ) : prints[0] ? (
            <Print item={prints[0]} assets={library.assets} />
          ) : (
            <span className="grid size-full place-items-center bg-surface-2">
              <FolderOpen className="size-5 text-muted" />
            </span>
          )}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full border-2"
            style={{ borderColor: color }}
          />
          <span className="truncate text-[15.5px] font-semibold tracking-[-0.01em] text-ink">
            {collection.name as string}
          </span>
        </span>
        <span className="mt-0.5 block text-[12.5px] text-muted">
          {t('page.count', { count: members.length })}
        </span>
      </span>
      <ArrowUpRight
        className="size-4.5 shrink-0 text-muted transition-[transform,color] duration-(--dur) ease-(--ease-out) group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5 group-hover/link:text-ink"
        aria-hidden
      />
    </a>
  );
}

function Print({ item, assets }: { item: Row; assets: Map<string, Row[]> }) {
  const asset = cardAsset(item, assets.get(item.id));
  if (asset && cardKind(item) !== 'paper') {
    return <AssetImage asset={asset} alt="" className="size-full" />;
  }
  return (
    <span className="flex size-full items-center justify-center bg-surface p-1.5 text-center">
      <span className="font-display line-clamp-3 text-[9px] leading-tight text-ink/80">
        {excerpt(item.body_md ?? item.title, 60)}
      </span>
    </span>
  );
}

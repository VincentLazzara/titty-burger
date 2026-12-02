// The open item's action row (Direction A, approved 2026-11-14), under its title in the details
// column: ONE labeled primary button, then quiet icon buttons, then More (⋯). The primary is "Open
// site" for a page, link, article, video, product or lot with a web address, "Download" for a
// picture or file whose own file is uploaded, and nothing for a note. The icon buttons are Open
// the source (a picture's page), Mark as read or unread (reading items), Favorite, Copy link (with
// a web address) and Archive. More holds the rest: Pin (on a collection page only, WP-10.37), Add
// to collection, Refresh preview (a saved website, WP-10.12), Make Bench project (WP-10.69,
// BenchDialog.tsx) and Move to Trash, which is one tap with Undo in its toast, as the context menu
// does (trash.ts). Favorite and Archive are pressed while that state is on, so their names stay
// put; Mark as read names what it will do ("Mark as unread" while the item is read). It is a
// toolbar with one Tab stop and the arrows along it (ui/kit/dock), so the overlay's arrows do not
// page the item from here. On a phone it is the bar at the panel's foot (Overlay.tsx), keeping its
// height in --item-dock-h so the toasts rise above it (layout.css). An item in Trash has no row:
// its Restore and Delete now stay in the Trash box. Favorite, Archive and Pin go on the library's
// undo stack as F, E and P do (undoable.ts; round 2 review), so ⌘Z after them undoes them.
import type { Row } from '@saver/extension/sync/merge';
import {
  Archive,
  ArrowUpRight,
  BookCheck,
  Download,
  Ellipsis,
  FolderKanban,
  FolderPlus,
  Heart,
  Link as LinkIcon,
  Pin,
  PinOff,
  RefreshCw,
  SquareArrowOutUpRight,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { isRead, isReadingItem } from '@/core/reading';
import { isVideoMime, storedVideo } from '@/core/video';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { AppDock, AppDockItem } from '@/ui/kit/dock';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@/ui/kit/menu';
import { BenchDialog } from './BenchDialog';
import { AddToCollectionItems, addableCollections } from './CollectionsField';
import { downloadableAsset, downloadAsset } from './download';
import { usePins } from './pins';
import { usePreviewRefresh } from './preview_refresh';
import { markRead } from './read';
import { trashWithUndo } from './trash';
import { flagWithUndo } from './undoable';

/** The item's web address when it has one a browser can open (not a file or app link). */
export function sourceOf(item: Row): string | null {
  return typeof item.source_url === 'string' && /^https?:/i.test(item.source_url)
    ? item.source_url
    : null;
}

/** Items that are a page on the web: their primary action opens it. */
const PAGE_TYPES = new Set(['bookmark', 'link', 'article', 'video', 'product', 'auction']);
/** Items whose text is the item: no primary action. */
const NOTE_TYPES = new Set(['note', 'text']);

export const isPageItem = (item: Row) => PAGE_TYPES.has(item.type as string);

/**
 * The row's one labeled button: open the page, download the file, or none. A stored video
 * (WP-10.60) downloads its file, as a picture does; a linked one opens its site.
 */
export function primaryAction(item: Row, assets: Row[] | undefined): 'open' | 'download' | null {
  const type = item.type as string;
  if (NOTE_TYPES.has(type)) return null;
  if (storedVideo(item, assets) && downloadableAsset(assets)) return 'download';
  if (PAGE_TYPES.has(type)) return sourceOf(item) ? 'open' : null;
  return downloadableAsset(assets) ? 'download' : null;
}

export function ItemDock({ item, className }: { item: Row; className?: string }) {
  const { account, cache, library, organize, notify } = useApp();
  const pins = usePins();
  const preview = usePreviewRefresh(item);
  const [saving, setSaving] = useState(false);
  const [bench, setBench] = useState(false);
  const ids = [item.id];
  const assets = library.assets?.get(item.id);
  const source = sourceOf(item);
  const primary = primaryAction(item, assets);
  const fav = Boolean(item.favorite);
  const pinned = item.pin_key != null;
  const archived = Boolean(item.archived);
  const reading = isReadingItem(item, library.index);
  const read = isRead(item);
  const open = () => {
    if (source) window.open(source, '_blank', 'noopener,noreferrer');
  };
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      notify(t('overlay.dock.copied'));
    } catch {
      // No clipboard (an insecure page, a refused permission): say so instead of failing quietly.
      notify(t('overlay.dock.copyFailed'), 'error');
    }
  };
  const download = async () => {
    const file = downloadableAsset(assets);
    if (!file || saving) return;
    setSaving(true);
    try {
      await downloadAsset(
        cache,
        file,
        (item.title as string) || t(`type.${item.type as string}`),
        // A video streams from a signed URL, never through the display cache (WP-10.60).
        isVideoMime(file.mime) ? account.blobs : undefined,
      );
    } catch {
      notify(t('overlay.action.downloadFailed'), 'error');
    } finally {
      setSaving(false);
    }
  };
  const canAdd = addableCollections(library.index, item.id).length > 0;
  const refreshable = preview.offered && preview.note !== 'refused';

  return (
    <AppDock
      role="toolbar"
      label={t('overlay.dock.label')}
      className={className}
      variant="row"
      tipSide="bottom"
      heightVar="--item-dock-h"
      data-item-dock=""
      data-primary={primary ?? 'none'}
    >
      {primary === 'open' && (
        <button
          type="button"
          className="dock-tile dock-primary"
          onClick={open}
          data-primary-action="open"
        >
          {t('overlay.action.openSite')}
          <ArrowUpRight aria-hidden strokeWidth={2} />
        </button>
      )}
      {primary === 'download' && (
        <button
          type="button"
          className="dock-tile dock-primary"
          aria-busy={saving || undefined}
          onClick={() => void download()}
          data-primary-action="download"
        >
          <Download aria-hidden strokeWidth={2} />
          {t('overlay.action.download')}
        </button>
      )}
      {source && primary !== 'open' && (
        <AppDockItem icon={SquareArrowOutUpRight} label={t('media.openLink')} onClick={open} />
      )}
      {reading && (
        <AppDockItem
          icon={BookCheck}
          label={read ? t('reading.markUnread') : t('reading.markRead')}
          on={read}
          data-read-toggle=""
          onClick={() => void markRead(organize, notify, [item], !read)}
        />
      )}
      <AppDockItem
        icon={Heart}
        label={t('organize.favorite')}
        active={fav}
        data-fill=""
        onClick={() => void flagWithUndo(organize, notify, 'favorite', !fav, ids, () => item)}
      />
      {source && (
        <AppDockItem
          icon={LinkIcon}
          label={t('overlay.dock.copyLink')}
          onClick={() => void copy(source)}
        />
      )}
      <AppDockItem
        icon={Archive}
        label={t('organize.archive')}
        active={archived}
        onClick={() =>
          void flagWithUndo(
            organize,
            notify,
            'archived',
            !archived,
            ids,
            () => item,
            archived ? t('organize.unarchived') : t('organize.archived'),
          )
        }
      />
      <Menu>
        <MenuTrigger asChild>
          <AppDockItem icon={Ellipsis} label={t('overlay.action.more')} data-more="" />
        </MenuTrigger>
        <MenuContent side="bottom" align="end" className="min-w-[220px]">
          {pins && (
            <MenuItem
              icon={pinned ? <PinOff /> : <Pin />}
              onSelect={() =>
                void flagWithUndo(organize, notify, 'pinned', !pinned, ids, () => item)
              }
            >
              {pinned ? t('organize.unpin') : t('organize.pin')}
            </MenuItem>
          )}
          <MenuSub>
            <MenuSubTrigger icon={<FolderPlus />} disabled={!canAdd}>
              {t('collections.add')}
            </MenuSubTrigger>
            <MenuSubContent>
              <AddToCollectionItems item={item} />
            </MenuSubContent>
          </MenuSub>
          {refreshable && (
            <MenuItem
              icon={<RefreshCw />}
              disabled={preview.unavailable}
              onSelect={() => void preview.refresh()}
            >
              {t('preview.refresh')}
            </MenuItem>
          )}
          <MenuItem icon={<FolderKanban />} onSelect={() => setBench(true)} data-bench-action="">
            {t('bench.make')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            danger
            icon={<Trash2 />}
            onSelect={() => void trashWithUndo(organize, notify, ids)}
          >
            {t('organize.trash')}
          </MenuItem>
        </MenuContent>
      </Menu>
      <BenchDialog item={item} open={bench} onOpenChange={setBench} />
    </AppDock>
  );
}

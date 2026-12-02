// "Use as page header" (WP-10.65, ADR-0021 §3 version menu, §4): the item panel opened over a
// collection page can make one of the item's versions that page's header. The library screen
// provides the page it is over; with none (Home, a search, a library page) the menu item is not
// shown. The version's bytes are copied into a new collection_media row (a page header is never an
// item asset: 0032), named by `cover_media` with its provenance in `cover_fx`; the page's previous
// header row is kept.
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import { createContext, useContext, useMemo } from 'react';
import { readSpec } from '@/core/effects/registry';
import { COVER_MIMES, MAX_COVER_BYTES } from '@/core/page/cover_upload';
import type { FxSource } from '@/core/page/media_fx';
import { copyAsHeader } from '@/core/page/page_effects';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import type { PageController } from './controller';

export interface HeaderTarget {
  /** The page's collection name, for the menu's hint and the notice. */
  name: string;
  /** Makes `asset`, a version of `item`, the page's header. */
  use(item: Row, asset: Row): Promise<void>;
}

export const HeaderTargetContext = createContext<HeaderTarget | null>(null);

export function useHeaderTarget(): HeaderTarget | null {
  return useContext(HeaderTargetContext);
}

/** Whether a version can be a page header: an image of a type a header takes. */
export function headerable(asset: Row): boolean {
  return (
    COVER_MIMES.includes(String(asset.mime)) &&
    asset.state === 'uploaded' &&
    asset.deleted_at == null &&
    !(Number(asset.bytes) > MAX_COVER_BYTES)
  );
}

const size = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);

/**
 * What the header is restyled from later: an effect version's own source (its source_asset_id),
 * so that the header's Effect tab bakes from the photo and never stacks an effect on a baked one
 * (ADR-0021 §4; review of WP-10.65); any other version is its own source.
 */
export function headerSourceOf(item: Row, asset: Row): FxSource {
  const from = asset.role === 'effect' ? asset.source_asset_id : null;
  const id = typeof from === 'string' && from ? from : String(asset.id);
  return { kind: 'asset', id, item_id: String(item.id) };
}

/** The header target of the page the library shows, or null when it shows none. */
export function useHeaderTargetOf(controller: PageController | null): HeaderTarget | null {
  const { cache, notify, sync } = useApp();
  const editor = controller?.editor ?? null;
  const name = (controller?.collection?.name as string | undefined) ?? '';
  return useMemo(() => {
    if (!editor) return null;
    return {
      name,
      async use(item, asset) {
        try {
          const blob = await cache.blob({
            sha256: asset.sha256 as string,
            bucket: asset.bucket as string,
            storage_path: asset.storage_path as string,
            mime: asset.mime as string,
          });
          await copyAsHeader(editor, {
            id: uuid7(),
            file: {
              bytes: new Uint8Array(await blob.arrayBuffer()),
              mime: String(asset.mime),
              width: size(asset.width),
              height: size(asset.height),
            },
            from: headerSourceOf(item, asset),
            spec: readSpec(asset.edit_params),
          });
          void sync.sync().catch(() => undefined);
          notify(t('versions.headerSet', { name }));
        } catch {
          notify(t('versions.headerFailed'), 'error');
        }
      },
    };
  }, [editor, name, cache, notify, sync]);
}

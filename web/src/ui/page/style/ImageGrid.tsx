// Saved pictures to pick from (WP-10.15, ADR-0013 §3): the backdrop picker's Image tab and the
// cover picker. This collection's pictures first, or the whole library's; a search by title, site
// or address; a grid of thumbnails from the display cache that the arrow keys move through.
import { Check, ImageOff, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented, SegmentedItem } from '@/ui/kit/controls';
import { Tip } from '@/ui/kit/popover';
import { AssetImage } from '@/ui/library/media';
import { gridKeys } from './gridNav';
import { libraryImages, matchImages, type ImageChoice } from './images';

type Scope = 'collection' | 'library' | 'upload';

export function ImageGrid({
  collection,
  value,
  onPick,
  label,
  upload,
}: {
  /** This collection's pictures, in page order. */
  collection: ImageChoice[];
  /** The item picked now. */
  value: string | null;
  onPick(choice: ImageChoice): void;
  label: string;
  /** A third tab, "Upload" (the cover picker, WP-10.35): a file from this device. */
  upload?: ReactNode;
}) {
  const { library } = useApp();
  const [scope, setScope] = useState<Scope>(collection.length > 0 ? 'collection' : 'library');
  const [query, setQuery] = useState('');
  const list = useMemo(
    () =>
      scope === 'collection'
        ? matchImages(collection, query)
        : libraryImages(library.index, library.assets, query),
    [scope, collection, query, library.index, library.assets],
  );
  return (
    <div className="space-y-2.5">
      <Segmented
        type="single"
        value={scope}
        onValueChange={(v) => v && setScope(v as Scope)}
        aria-label={t('page.style.imageScope')}
        className="flex w-full"
      >
        <SegmentedItem value="collection" className="flex-1">
          {t('page.style.imageCollection')}
        </SegmentedItem>
        <SegmentedItem value="library" className="flex-1">
          {t('page.style.imageLibrary')}
        </SegmentedItem>
        {upload && (
          <SegmentedItem value="upload" className="flex-1">
            {t('page.style.imageUpload')}
          </SegmentedItem>
        )}
      </Segmented>
      {scope === 'upload' ? (
        upload
      ) : (
        <>
          <label className="style-search">
            <Search className="size-3.5 shrink-0 text-muted" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('page.style.imageSearch')}
              aria-label={t('page.style.imageSearch')}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-muted"
            />
          </label>
          {list.length === 0 ? (
            <div className="style-empty">
              <ImageOff className="size-5 text-muted" aria-hidden />
              <p className="text-[12.5px] font-medium text-ink">
                {query.trim()
                  ? t('page.style.imageNone', { query: query.trim() })
                  : scope === 'collection'
                    ? t('page.style.imageNoneHere')
                    : t('page.style.imageNoneAtAll')}
              </p>
              {scope === 'collection' && !query.trim() && (
                <button
                  type="button"
                  className="style-link-button"
                  onClick={() => setScope('library')}
                >
                  {t('page.style.imageBrowse')}
                </button>
              )}
            </div>
          ) : (
            <div role="group" aria-label={label} className="style-image-grid" onKeyDown={gridKeys}>
              {list.map((c) => {
                const on = c.item.id === value;
                const cell = (
                  <button
                    key={c.item.id}
                    type="button"
                    data-grid-cell=""
                    data-image-choice={c.item.id}
                    className="style-image-cell pressable"
                    aria-pressed={on}
                    aria-label={c.title || t('page.style.imageUntitled')}
                    onClick={() => onPick(c)}
                  >
                    <AssetImage
                      asset={c.thumb}
                      tint={c.dominant}
                      className="absolute inset-0"
                      alt=""
                    />
                    {on && (
                      <span className="style-image-check" aria-hidden>
                        <Check className="size-3" />
                      </span>
                    )}
                  </button>
                );
                return c.title ? (
                  <Tip key={c.item.id} label={c.title} side="top">
                    {cell}
                  </Tip>
                ) : (
                  cell
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

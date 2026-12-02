// A collection page's cover (WP-10.15, ADR-0013 §3 `cover`, `cover_height`; Craft's Cover image):
// a saved picture, from this collection first, as the band over the title; remove it; set its
// height. The height slider shows its value as it moves and writes once on release, so a drag is
// one undo step (the band's own foot can be dragged too, PageHeader). The Upload tab takes a
// picture from this device without saving it as an item (WP-10.35, ADR-0018 §7).
//
// WP-10.65 (ADR-0021 §4): once the page has a header, the pop-over has an Effect tab beside the
// pictures (HeaderEffects: effect tiles, page colours or riso inks, a size, "Save header").
import { ImagePlus, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { COVER_MIMES } from '@/core/page/cover_upload';
import type { MediaFx } from '@/core/page/media_fx';
import { COVER_HEIGHT } from '@/core/page/style';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented, SegmentedItem, Slider } from '@/ui/kit/controls';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/kit/popover';
import { AssetImage, useMediaRow } from '@/ui/library/media';
import { useCoverUpload } from './coverUpload';
import { HeaderEffectPanel } from './HeaderEffects';
import { ImageGrid } from './ImageGrid';
import { imageChoice, type ImageChoice } from './images';
import { useFieldPlacement } from './useNarrow';

export function CoverPicker({
  cover,
  coverMedia = null,
  coverFx = null,
  height,
  collection,
  onChange,
}: {
  /** The cover's item id. */
  cover: string | null;
  /** An uploaded cover's collection_media id. */
  coverMedia?: string | null;
  /** How the uploaded cover was made, when it was styled (WP-10.65). */
  coverFx?: MediaFx | null;
  height: number;
  collection: ImageChoice[];
  onChange(patch: { cover?: string | null; cover_height?: number }): void;
}) {
  const { library } = useApp();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'image' | 'effect'>('image');
  const [live, setLive] = useState<number | null>(null);
  const place = useFieldPlacement();
  const item = cover ? library.index.byId.get(cover) : undefined;
  const choice = item ? imageChoice(item, library.assets) : null;
  const media = useMediaRow(coverMedia);
  const has = cover != null || coverMedia != null;
  const mediaName = coverFx?.spec ? t('page.fx.styledHeader') : t('page.style.imageUpload');
  const shown = live ?? height;
  return (
    <div className="space-y-3">
      <Popover
        open={open}
        onOpenChange={(o) => {
          if (o) place.measure();
          if (o) setTab('image');
          setOpen(o);
        }}
      >
        <div className="style-field">
          <span className="style-field-label">{t('page.style.cover')}</span>
          <PopoverTrigger asChild>
            <button
              ref={place.ref}
              type="button"
              className="style-field-button"
              aria-label={t('page.style.fieldValue', {
                label: t('page.style.cover'),
                value: coverMedia
                  ? mediaName
                  : choice
                    ? choice.title || t('page.style.imageUntitled')
                    : t('page.style.coverNone'),
              })}
            >
              {coverMedia ? (
                <AssetImage asset={null} media={media} className="style-cover-thumb" alt="" />
              ) : choice ? (
                <AssetImage
                  asset={choice.thumb}
                  tint={choice.dominant}
                  className="style-cover-thumb"
                  alt=""
                />
              ) : (
                <ImagePlus className="size-4 text-muted" aria-hidden />
              )}
              <span className={has ? 'truncate' : 'truncate text-muted'}>
                {coverMedia
                  ? mediaName
                  : choice
                    ? choice.title || t('page.style.imageUntitled')
                    : t('page.style.coverAdd')}
              </span>
            </button>
          </PopoverTrigger>
        </div>
        <PopoverContent
          {...place.content}
          collisionPadding={12}
          className={`flex max-h-[min(620px,var(--radix-popover-content-available-height))] ${has && tab === 'effect' ? 'w-[340px]' : 'w-[300px]'} flex-col p-0`}
          aria-label={t('page.style.cover')}
        >
          {has && (
            <div className="border-b border-line p-1.5">
              <Segmented
                type="single"
                value={tab}
                onValueChange={(v) => v && setTab(v === 'effect' ? 'effect' : 'image')}
                aria-label={t('page.fx.tabs')}
                className="flex w-full"
              >
                <SegmentedItem value="image" className="flex-1">
                  {t('page.fx.tab.image')}
                </SegmentedItem>
                <SegmentedItem value="effect" className="flex-1">
                  {t('page.fx.tab.effect')}
                </SegmentedItem>
              </Segmented>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            {has && tab === 'effect' ? (
              <HeaderEffectPanel onSaved={() => setOpen(false)} />
            ) : (
              <ImageGrid
                collection={collection}
                value={cover}
                onPick={(c) => {
                  if (c.item.id !== cover) onChange({ cover: c.item.id });
                  setOpen(false);
                }}
                label={t('page.style.cover')}
                upload={<UploadTab onDone={() => setOpen(false)} />}
              />
            )}
          </div>
          {has && tab === 'image' && (
            <div className="border-t border-line px-3 py-2.5">
              <button
                type="button"
                className="style-link-button text-danger"
                onClick={() => {
                  onChange({ cover: null });
                  setOpen(false);
                }}
              >
                <Trash2 className="size-3.5" aria-hidden />
                {t('page.cover.remove')}
              </button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {has && (
        <div className="style-field">
          <span className="style-field-label">{t('page.style.coverHeight')}</span>
          <div className="flex w-[150px] items-center gap-2.5">
            <Slider
              min={COVER_HEIGHT.min}
              max={COVER_HEIGHT.max}
              step={10}
              value={[shown]}
              onValueChange={([v]) => setLive(v)}
              onValueCommit={([v]) => {
                setLive(null);
                if (v !== height) onChange({ cover_height: v });
              }}
              aria-label={t('page.style.coverHeight')}
            />
            <span className="w-11 shrink-0 text-right text-[11.5px] text-muted tabular-nums">
              {t('page.style.px', { value: shown })}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Customize › Cover › Upload: a picture from this device becomes the cover, not an item. */
export function UploadTab({ onDone }: { onDone(): void }) {
  const upload = useCoverUpload();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="style-empty" data-cover-upload="">
      <Upload className="size-5 text-muted" aria-hidden />
      <button type="button" className="style-link-button" onClick={() => input.current?.click()}>
        {t('page.style.uploadChoose')}
      </button>
      <p className="text-[11.5px] text-muted">{t('page.style.uploadHint')}</p>
      <input
        ref={input}
        type="file"
        accept={COVER_MIMES.join(',')}
        className="sr-only"
        tabIndex={-1}
        aria-label={t('page.style.uploadChoose')}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void upload(file).then((ok) => ok && onDone());
        }}
      />
    </div>
  );
}

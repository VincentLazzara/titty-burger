// "Header style" on the page's cover band (WP-10.65, ADR-0021 §4; the approved mockup, Design
// artifact "Image Effects Editor", Header artboard): a pop-over with three tabs. Image picks the
// header picture (this collection's, the library's, or an upload, as the Customize panel does);
// Effect styles it (HeaderEffects); Position sets the band's height. The band shows the effect
// tab's choice while the pop-over is open.
import { Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { COVER_HEIGHT } from '@/core/page/style';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented, SegmentedItem, Slider } from '@/ui/kit/controls';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/kit/popover';
import { usePage } from '../context';
import { UploadTab } from './CoverPicker';
import { HeaderEffectPanel } from './HeaderEffects';
import { ImageGrid } from './ImageGrid';
import { collectionImages } from './images';

type Tab = 'image' | 'effect' | 'position';

export function HeaderStyleButton() {
  const { style, page, run } = usePage();
  const { library } = useApp();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('effect');
  const [height, setHeight] = useState<number | null>(null);
  const images = useMemo(
    () => (open ? collectionImages(page, library.index, library.assets) : []),
    [open, page, library.index, library.assets],
  );
  const shownHeight = height ?? style.coverHeight;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="page-cover-style pressable" data-header-style="">
          <Sparkles className="size-[15px]" aria-hidden />
          {t('page.fx.headerStyle')}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        collisionPadding={12}
        className="flex max-h-[min(640px,var(--radix-popover-content-available-height))] w-[340px] flex-col p-0"
        aria-label={t('page.fx.headerStyle')}
      >
        <div className="border-b border-line p-1.5">
          <Segmented
            type="single"
            value={tab}
            onValueChange={(v) => v && setTab(v as Tab)}
            aria-label={t('page.fx.tabs')}
            className="flex w-full"
          >
            <SegmentedItem value="image" className="flex-1">
              {t('page.fx.tab.image')}
            </SegmentedItem>
            <SegmentedItem value="effect" className="flex-1">
              {t('page.fx.tab.effect')}
            </SegmentedItem>
            <SegmentedItem value="position" className="flex-1">
              {t('page.fx.tab.position')}
            </SegmentedItem>
          </Segmented>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3.5 pb-4">
          {tab === 'image' && (
            <ImageGrid
              collection={images}
              value={style.cover}
              onPick={(c) => {
                if (c.item.id !== style.cover) void run((ed) => ed.setStyle({ cover: c.item.id }));
                setTab('effect');
              }}
              label={t('page.style.cover')}
              upload={<UploadTab onDone={() => setTab('effect')} />}
            />
          )}
          {tab === 'effect' && <HeaderEffectPanel onSaved={() => setOpen(false)} />}
          {tab === 'position' && (
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between text-[13px]">
                <span>{t('page.style.coverHeight')}</span>
                <span className="font-mono text-[12px] text-muted tabular-nums">
                  {t('page.style.px', { value: shownHeight })}
                </span>
              </div>
              <Slider
                min={COVER_HEIGHT.min}
                max={COVER_HEIGHT.max}
                step={10}
                value={[shownHeight]}
                onValueChange={([v]) => setHeight(v)}
                onValueCommit={([v]) => {
                  setHeight(null);
                  if (v !== style.coverHeight) void run((ed) => ed.setStyle({ cover_height: v }));
                }}
                aria-label={t('page.style.coverHeight')}
                thumbLabel={t('page.style.coverHeight')}
              />
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

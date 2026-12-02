// The style gallery (WP-10.15, ADR-0013 §3; Craft's "All styles"): every preset as a small page on
// its backdrop, named in its own font, the current one marked; a search; and "From this
// collection": each of the collection's saved pictures as an immersive or faded backdrop, with
// document, text and accent colors drawn from its dominant color (style.docColorsFromImage), so
// the page reads whatever the picture. A pick is one style write and closes the gallery.
// WP-10.27 (R-44): a preset whose gradient has a live preset shows a still frame of its shader
// and moves while the pointer or focus is on it (one live swatch); picking it makes it live.
import { Check, Search, Sparkles } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useMemo, useState } from 'react';
import {
  PRESETS,
  imageBackdropPatch,
  normalizePageStyle,
  presetCanBeLive,
  presetPatch,
  styleMatchesPreset,
  type BackdropMode,
  type PagePatch,
  type PageStyle,
  type Preset,
} from '@/core/page/style';
import { t } from '@/messages/t';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { Segmented, SegmentedItem } from '@/ui/kit/controls';
import { useAssetUrl } from '@/ui/library/media';
import { FONT_FACES } from './FontPicker';
import { gridKeys } from './gridNav';
import { matchImages, type ImageChoice } from './images';
import { StylePreview } from './StylePreview';

const MAX_IMAGES = 24;

export interface StyleGalleryProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  style: PageStyle;
  collection: ImageChoice[];
  onPick(patch: PagePatch): void;
}

export function StyleGallery({ open, onOpenChange, style, collection, onPick }: StyleGalleryProps) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<BackdropMode>('immersive');
  const q = query.trim().toLowerCase();
  const presets = useMemo(
    () => PRESETS.filter((p) => !q || t(p.name).toLowerCase().includes(q) || p.id.includes(q)),
    [q],
  );
  const images = useMemo(
    () => matchImages(collection, query).slice(0, MAX_IMAGES),
    [collection, query],
  );
  const pick = (patch: PagePatch) => {
    onPick(patch);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('page.style.gallery')}
        description={t('page.style.galleryLead')}
        className="style-gallery w-[min(1040px,calc(100vw-24px))] max-h-[88vh]"
      >
        <label className="style-search sticky top-0 z-10 mb-4">
          <Search className="size-4 shrink-0 text-muted" aria-hidden />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('page.style.gallerySearch')}
            aria-label={t('page.style.gallerySearch')}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-muted"
          />
        </label>
        {presets.length > 0 && (
          <section aria-label={t('page.style.styles')}>
            <h3 className="page-inspector-heading">{t('page.style.styles')}</h3>
            <div className="style-gallery-grid" onKeyDown={gridKeys}>
              {presets.map((p, i) => (
                <PresetCard
                  key={p.id}
                  preset={p}
                  index={i}
                  current={styleMatchesPreset(style, p.id)}
                  onPick={() => pick(presetPatch(p.id, presetCanBeLive(p.id)))}
                />
              ))}
            </div>
          </section>
        )}
        <section aria-label={t('page.style.fromCollection')} className="mt-7">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="page-inspector-heading m-0 flex items-center gap-1.5">
              <Sparkles className="size-3 text-mark" aria-hidden />
              {t('page.style.fromCollection')}
            </h3>
            {collection.length > 0 && (
              <Segmented
                type="single"
                value={mode}
                onValueChange={(v) => v && setMode(v as BackdropMode)}
                aria-label={t('page.style.mode')}
              >
                <SegmentedItem value="immersive">{t('page.style.immersive')}</SegmentedItem>
                <SegmentedItem value="faded">{t('page.style.faded')}</SegmentedItem>
              </Segmented>
            )}
          </div>
          {images.length > 0 ? (
            <div className="style-gallery-grid" onKeyDown={gridKeys}>
              {images.map((c, i) => (
                <ImageStyleCard
                  key={c.item.id}
                  choice={c}
                  mode={mode}
                  index={i}
                  current={
                    style.backdrop.kind === 'image' &&
                    style.backdrop.value === c.item.id &&
                    style.backdrop.mode === mode
                  }
                  onPick={() => pick(imageBackdropPatch(c.item.id, c.dominant, mode))}
                />
              ))}
            </div>
          ) : (
            <p className="style-empty text-[12.5px] text-muted">
              {collection.length === 0
                ? t('page.style.fromCollectionEmpty')
                : t('page.style.galleryNone', { query: query.trim() })}
            </p>
          )}
        </section>
        {presets.length === 0 && images.length === 0 && collection.length > 0 && (
          <p className="sr-only" role="status">
            {t('page.style.galleryNone', { query: query.trim() })}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function GalleryCard({
  index,
  current,
  label,
  onPick,
  preview,
  name,
  fontFamily,
  onHover,
  badge,
}: {
  index: number;
  current: boolean;
  label: string;
  onPick(): void;
  preview: React.ReactNode;
  name: string;
  fontFamily?: string;
  onHover?(on: boolean): void;
  badge?: React.ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.button
      type="button"
      data-grid-cell=""
      className="style-gallery-card"
      aria-label={label}
      aria-pressed={current}
      onClick={onPick}
      onPointerEnter={() => onHover?.(true)}
      onPointerLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
      initial={reduce ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        delay: reduce ? 0 : Math.min(index, 16) * 0.018,
        type: 'spring',
        stiffness: 420,
        damping: 34,
      }}
      whileHover={reduce ? undefined : { y: -4 }}
      whileTap={reduce ? undefined : { scale: 0.975 }}
    >
      {preview}
      <span className="style-gallery-name">
        <span className="truncate" style={{ fontFamily }}>
          {name}
        </span>
        {badge}
        {current && (
          <span className="style-current" aria-hidden>
            <Check className="size-3" />
          </span>
        )}
      </span>
    </motion.button>
  );
}

function PresetCard({
  preset,
  index,
  current,
  onPick,
}: {
  preset: Preset;
  index: number;
  current: boolean;
  onPick(): void;
}) {
  const style = useMemo(() => normalizePageStyle({ preset: preset.id }), [preset.id]);
  const name = t(preset.name);
  const live = presetCanBeLive(preset.id);
  const [hover, setHover] = useState(false);
  return (
    <GalleryCard
      index={index}
      current={current}
      label={name}
      onPick={onPick}
      name={name}
      fontFamily={FONT_FACES[preset.font]}
      onHover={live ? setHover : undefined}
      badge={
        live ? (
          <span className="look-live-pill" aria-hidden>
            <Sparkles className="size-2.5" />
            {t('customize.liveBadge')}
          </span>
        ) : undefined
      }
      preview={
        <StylePreview style={style} title={name} shader={live ? { live: hover } : undefined} />
      }
    />
  );
}

function ImageStyleCard({
  choice,
  mode,
  index,
  current,
  onPick,
}: {
  choice: ImageChoice;
  mode: BackdropMode;
  index: number;
  current: boolean;
  onPick(): void;
}) {
  const { url } = useAssetUrl(choice.thumb);
  const style = useMemo(
    () => normalizePageStyle(imageBackdropPatch(choice.item.id, choice.dominant, mode)),
    [choice.item.id, choice.dominant, mode],
  );
  const name = choice.title || t('page.style.imageUntitled');
  return (
    <GalleryCard
      index={index}
      current={current}
      label={t('page.style.imageStyle', { name })}
      onPick={onPick}
      name={name}
      preview={<StylePreview style={style} imageUrl={url} title={name} />}
    />
  );
}

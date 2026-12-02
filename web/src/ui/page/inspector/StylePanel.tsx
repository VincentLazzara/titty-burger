// The inspector's Style tab, "Customize" (WP-10.15, ADR-0013 §3; WP-10.27, 07 §4.9, R-42 to
// R-47; F8, F10, F14): the page's style in miniature and the style gallery's presets in a strip
// that scrolls sideways (EdgeScroller, audit #40), then Background (none, color, gradient,
// pattern, image; a gradient with a live preset offers Live and its motion), Texture, Cards (the
// frame, then a face per kind of item, "Library default" first), Captions, Spacing, and Document
// (palettes, then document, text, heading and accent colors with the contrast check, wide page,
// cover, separator, font); on a page with subcollections, Subcollections (WP-10.62: the strip,
// read-down, cards or folders, the folders' colors and hover). A text, heading or accent color
// that does not read on the document (or on the library's surface, which changes with its theme)
// is shown adjusted (adaptColor); the warning says so and offers the suggested color to keep.
// Every change is one `setStyle` write of the keys it changes (a map write), so ⌘Z takes it back
// and another browser's change to another key survives; the page follows live, its backdrop
// cross-fading. The strip and the gallery show live presets as still frames and move the one
// under the pointer. "Reset to Original" clears the page's look.
import { RotateCcw, Sparkles, TriangleAlert, WandSparkles } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PRESETS,
  contrastRatio,
  normalizePageStyle,
  presetById,
  presetCanBeLive,
  presetPatch,
  readPageProps,
  styleMatchesPreset,
  textColorFor,
  type PagePatch,
  type PageStyle,
} from '@/core/page/style';
import { palettePatch } from '@/core/page/palettes';
import { t } from '@/messages/t';
import { loadPageFont } from '@/prefs/theme';
import { useApp } from '@/ui/app/context';
import { Switch } from '@/ui/kit/controls';
import { Tip } from '@/ui/kit/popover';
import { EdgeScroller } from '@/ui/layout/EdgeScroller';
import { useAssetUrl, useMediaRow, useMediaUrl } from '@/ui/library/media';
import { usePage } from '../context';
import { BackdropPicker } from '../style/BackdropPicker';
import { CardStylePicker, SeparatorPicker } from '../style/ChoicePickers';
import { ChildrenPickers } from '../style/ChildrenPickers';
import { ColorField } from '../style/ColorField';
import { CoverPicker } from '../style/CoverPicker';
import { FontPicker } from '../style/FontPicker';
import { PalettePicker } from '../style/PalettePicker';
import { collectionImages, imageChoice } from '../style/images';
import { CaptionPicker, FacePicker, SpacingPicker, TexturePicker } from '../style/LookPickers';
import { StyleGallery } from '../style/StyleGallery';
import { StylePreview } from '../style/StylePreview';
import { ACCENT_COLORS, DOC_COLORS, TEXT_COLORS } from '../style/swatches';
import { AUTO_INK, tokenColor } from '../style/tokens';
import '@/styles/looks.css';

/** The name of the style a page shows: its preset's, a picture's, or "Custom". */
export function styleName(style: PageStyle): string {
  const preset = PRESETS.find((p) => styleMatchesPreset(style, p.id));
  if (preset) return t(preset.name);
  if (style.backdrop.kind === 'image' || style.backdrop.kind === 'media')
    return t('page.style.fromCollection');
  return t('page.style.custom');
}

/** The text color the page shows and the ground it sits on. */
export function shownContrast(style: PageStyle): { text: string; ground: string } {
  const ground = style.docColor ?? tokenColor('--surface', '#ffffff');
  const auto = style.docColor
    ? style.dark
      ? AUTO_INK.dark
      : AUTO_INK.light
    : tokenColor('--ink', AUTO_INK.light);
  return { text: style.textColor ?? auto, ground };
}

export function StylePanel() {
  const { style, page, collection, run } = usePage();
  const { library: lib } = useApp();
  const hasChildren = collection ? lib.index.hierarchy.children(collection.id).length > 0 : false;
  const { library } = useApp();
  const reduce = useReducedMotion();
  const [gallery, setGallery] = useState(false);
  useEffect(() => loadPageFont('rounded'), []);

  const images = useMemo(
    () => collectionImages(page, library.index, library.assets),
    [page, library.index, library.assets],
  );
  const write = (patch: PagePatch) =>
    void run((ed) => ed.setStyle(patch as Record<string, unknown>));

  // The page's own value of a color, or null when it follows its preset ("Automatic").
  const own = readPageProps(page.page?.block_props);
  const preset = presetById(style.preset);
  const ownColor = (stored: string | undefined, shown: string | null, fromPreset: string | null) =>
    stored ?? (shown !== fromPreset ? shown : null);
  const docValue = ownColor(own.doc_color, style.docColor, preset.doc_color);
  const textValue = ownColor(own.text_color, style.textColor, preset.text_color);
  const headingValue = ownColor(own.heading_color, style.headingColor, preset.heading_color);
  const accentValue = ownColor(own.accent, style.accent, preset.accent);

  const { text, ground } = shownContrast(style);
  const ratio = contrastRatio(text, ground);
  const suggestion = textColorFor(ground);

  // The miniature shows the page's own backdrop picture and cover.
  const pictureOf = (id: string | null) => {
    const item = id ? library.index.byId.get(id) : undefined;
    return item ? imageChoice(item, library.assets) : null;
  };
  const backdropPicture = style.backdrop.kind === 'image' ? pictureOf(style.backdrop.value) : null;
  const coverPicture = pictureOf(style.cover);
  const { url: pictureUrl } = useAssetUrl(backdropPicture?.thumb ?? null);
  // WP-10.65: a baked background (a collection_media row) shows in the miniature too.
  const backdropMedia = useMediaRow(style.backdrop.kind === 'media' ? style.backdrop.value : null);
  const mediaUrl = useMediaUrl(backdropMedia, style.backdrop.kind === 'media');
  const backdropUrl = style.backdrop.kind === 'media' ? mediaUrl : pictureUrl;
  const { url: coverUrl } = useAssetUrl(coverPicture?.thumb ?? null);

  const isOriginal = styleMatchesPreset(style, 'original') && !style.wide;
  const name = (collection?.name as string | undefined) ?? '';

  return (
    <div className="space-y-6 px-4 pt-1 pb-8" data-style-panel="">
      <section>
        <motion.button
          type="button"
          className="style-hero"
          onClick={() => setGallery(true)}
          aria-label={t('page.style.openGallery', { name: styleName(style) })}
          whileHover={reduce ? undefined : { y: -2 }}
          whileTap={reduce ? undefined : { scale: 0.985 }}
          transition={{ type: 'spring', stiffness: 420, damping: 30 }}
        >
          {/* The style's name under the miniature, not over its lines; on a phone the miniature
              sits small beside it, so the sheet keeps its room for the choices. */}
          <span className="flex items-center gap-3 md:block">
            <StylePreview
              style={style}
              imageUrl={backdropUrl}
              coverUrl={coverUrl}
              title={name}
              size="hero"
              shader={style.backdrop.live ? { live: false } : undefined}
              className="w-[42%] max-w-[168px] shrink-0 md:w-auto md:max-w-none"
            />
            <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-ink md:mt-2.5 md:ml-0.5">
              <WandSparkles className="size-3.5 shrink-0 text-mark" aria-hidden />
              <span className="truncate">{styleName(style)}</span>
              {style.backdrop.live && (
                <span className="look-live-pill">
                  <Sparkles className="size-2.5" aria-hidden />
                  {t('customize.liveBadge')}
                </span>
              )}
            </span>
          </span>
        </motion.button>
        <div className="mt-3 flex items-center justify-between gap-2">
          <h3 className="page-inspector-heading m-0">{t('page.style.styles')}</h3>
          <button
            type="button"
            className="style-link-button pressable"
            onClick={() => setGallery(true)}
          >
            {t('page.style.allStyles')}
          </button>
        </div>
        <PresetStrip style={style} onPick={(id, live) => write(presetPatch(id, live))} />
      </section>

      <section>
        <h3 className="page-inspector-heading">{t('customize.background')}</h3>
        <div className="style-group">
          <BackdropPicker
            style={style}
            collection={images}
            onChange={(backdrop) => write({ backdrop })}
          />
        </div>
      </section>

      <section>
        <h3 className="page-inspector-heading">{t('customize.texture')}</h3>
        <TexturePicker value={style.texture} onChange={(texture) => write({ texture })} />
      </section>

      <section>
        <h3 className="page-inspector-heading">{t('customize.cards')}</h3>
        <p className="look-hint">{t('customize.cardsHint')}</p>
        <p className="look-subheading">{t('customize.frame')}</p>
        <CardStylePicker value={style.cardStyle} onChange={(card_style) => write({ card_style })} />
        <FacePicker value={style.cardFaces} onChange={(card_faces) => write({ card_faces })} />
      </section>

      <section>
        <h3 className="page-inspector-heading">{t('customize.captions')}</h3>
        <CaptionPicker
          value={style.captionStyle}
          onChange={(caption_style) => write({ caption_style })}
        />
      </section>

      <section>
        <h3 className="page-inspector-heading">{t('customize.spacing')}</h3>
        <SpacingPicker value={style.spacing} onChange={(spacing) => write({ spacing })} />
      </section>

      {hasChildren && (
        <section data-children-section="">
          <h3 className="page-inspector-heading">{t('page.children.title')}</h3>
          <ChildrenPickers style={style} write={write} />
        </section>
      )}

      <section>
        <h3 className="page-inspector-heading">{t('customize.document')}</h3>
        <p className="look-subheading">{t('page.style.palette')}</p>
        <p className="look-hint">{t('page.style.paletteHint')}</p>
        <PalettePicker style={style} onPick={(id) => write(palettePatch(id, style))} />
        <div className="style-group mt-3">
          <ColorField
            label={t('page.style.docColor')}
            value={docValue}
            shown={style.docColor}
            swatches={DOC_COLORS}
            onChange={(c) => write({ doc_color: c })}
          />
          <ColorField
            label={t('page.style.textColor')}
            value={textValue}
            shown={style.textColor ?? (style.docColor ? text : null)}
            swatches={TEXT_COLORS}
            suggestion={suggestion}
            onChange={(c) => write({ text_color: c })}
          >
            {ratio < 4.5 && (
              <motion.div
                role="status"
                className="style-warning"
                initial={reduce ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
              >
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  {t('page.style.lowContrast', { ratio: ratio.toFixed(1) })}
                </span>
                <button
                  type="button"
                  className="style-warning-fix pressable"
                  onClick={() => write({ text_color: suggestion })}
                >
                  <span className="style-dot size-3" style={{ background: suggestion }} />
                  {t('page.style.useSuggested')}
                </button>
              </motion.div>
            )}
          </ColorField>
          <ColorField
            label={t('page.style.headingColor')}
            value={headingValue}
            shown={style.headingColor ?? style.textColor ?? (style.docColor ? text : null)}
            swatches={TEXT_COLORS}
            suggestion={suggestion}
            onChange={(c) => write({ heading_color: c })}
          />
          <ColorField
            label={t('page.style.accent')}
            value={accentValue}
            shown={style.accent}
            swatches={ACCENT_COLORS}
            ground={ground}
            onChange={(c) => write({ accent: c })}
          />
          <label className="style-field cursor-pointer">
            <span className="min-w-0">
              <span className="style-field-label block">{t('page.style.wide')}</span>
              <span className="block text-[11.5px] text-muted">{t('page.style.wideHint')}</span>
            </span>
            <Switch
              checked={style.wide}
              onCheckedChange={(wide) => write({ wide })}
              aria-label={t('page.style.wide')}
            />
          </label>
        </div>
        <p className="look-subheading">{t('page.style.coverSection')}</p>
        <div className="style-group">
          <CoverPicker
            cover={style.cover}
            coverMedia={style.coverMedia}
            coverFx={style.coverFx}
            height={style.coverHeight}
            collection={images}
            onChange={(patch) => write(patch)}
          />
        </div>
        <p className="look-subheading">{t('page.style.separator')}</p>
        <SeparatorPicker value={style.separator} onChange={(separator) => write({ separator })} />
        <p className="look-subheading">{t('page.style.font')}</p>
        <FontPicker value={style.font} onChange={(font) => write({ font })} />
      </section>

      <button
        type="button"
        className="style-reset pressable"
        disabled={isOriginal}
        onClick={() => write({ ...presetPatch('original'), wide: null })}
      >
        <RotateCcw className="size-3.5" aria-hidden />
        {t('page.style.reset')}
      </button>

      <StyleGallery
        open={gallery}
        onOpenChange={setGallery}
        style={style}
        collection={images}
        onPick={write}
      />
    </div>
  );
}

/**
 * The presets in a strip that scrolls sideways (EdgeScroller: edge fades and arrows); the current
 * one is marked and kept in view. A live preset is a still frame until the pointer is on it.
 */
function PresetStrip({
  style,
  onPick,
}: {
  style: PageStyle;
  onPick(id: string, live: boolean): void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const current = PRESETS.find((p) => styleMatchesPreset(style, p.id))?.id ?? null;
  const looks = useMemo(
    () => PRESETS.map((p) => ({ p, look: normalizePageStyle({ preset: p.id }) })),
    [],
  );
  useEffect(() => {
    if (!current) return;
    const strip = wrap.current?.querySelector<HTMLElement>('.edge-scroller-track');
    const el = strip?.querySelector<HTMLElement>(`[data-preset="${current}"]`);
    if (!strip || !el) return;
    const left = el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2;
    strip.scrollTo?.({ left, behavior: 'smooth' });
  }, [current]);
  return (
    <div ref={wrap} className="style-strip-wrap">
      <EdgeScroller
        label={t('page.style.styles')}
        gap={8}
        snap={false}
        trackClassName="style-strip-track"
      >
        {looks.map(({ p, look }) => {
          const name = t(p.name);
          const live = presetCanBeLive(p.id);
          return (
            <Tip key={p.id} label={name} side="top">
              <button
                type="button"
                data-preset={p.id}
                className="style-strip-item"
                aria-label={name}
                aria-pressed={current === p.id}
                onClick={() => onPick(p.id, live)}
                onPointerEnter={() => setHover(p.id)}
                onPointerLeave={() => setHover((h) => (h === p.id ? null : h))}
                onFocus={() => setHover(p.id)}
                onBlur={() => setHover((h) => (h === p.id ? null : h))}
              >
                <StylePreview
                  style={look}
                  title={name}
                  shader={live ? { live: hover === p.id } : undefined}
                />
                <span className="style-strip-name">{name}</span>
              </button>
            </Tip>
          );
        })}
      </EdgeScroller>
    </div>
  );
}

// What lies behind a collection page (WP-10.15, ADR-0013 §3; Craft's Backdrop): none, a color, a
// gradient (one of the gallery's or the user's own: start, end and direction), a pattern (grid,
// dots, lines, noise, paper and more), or a saved picture from this collection or the library.
// Any backdrop can be immersive or faded under the document's color, and blurred. Each pick is
// one style write, so ⌘Z takes it back; the page cross-fades to it (PageBackdrop). A write
// replaces the whole backdrop, so each one builds on the last one made here, not on the page as
// last drawn: Faded then Blur, quicker than the page rebuilds, keeps both.
//
// WP-10.27 (R-42, R-43; 07 §4.9): a gradient with a live preset offers "Live" (a switch beside the
// field) and, once live, its motion (Calm or Slow); the gradient grid marks those gradients.
//
// WP-10.65 (ADR-0021 §4): once the backdrop is a picture, the Image tab shows it with effects
// (BackgroundEffects: Photo, Dither, Halftone, Noisy, ASCII, Bitmap), a pattern size, "Fade into
// page colour" and a readability check; "Change" goes back to the grid. A baked one is a `media`
// backdrop (a collection_media row) and opens on the same tab.
import { Ban, Check, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  BACKDROPS,
  DEFAULT_STYLE,
  LIVE_PRESETS,
  backdropCss,
  customGradient,
  parseGradient,
  type Backdrop,
  type BackdropKind,
  type PageStyle,
} from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented, SegmentedItem, Switch } from '@/ui/kit/controls';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { useAssetUrl, useMediaRow, useMediaUrl } from '@/ui/library/media';
import { BackgroundEffectPanel } from './BackgroundEffects';
import { CustomColor, SwatchGrid } from './ColorField';
import { gridKeys } from './gridNav';
import { ImageGrid } from './ImageGrid';
import { imageChoice, type ImageChoice } from './images';
import { BACKDROP_COLORS, GRADIENT_ANGLES } from './swatches';
import { useFieldPlacement } from './useNarrow';

export const BLUR_ON = 18;
const TABS: readonly BackdropKind[] = ['none', 'color', 'gradient', 'pattern', 'image'];
const GRADIENTS = Object.keys(BACKDROPS).filter((id) => BACKDROPS[id].kind === 'gradient');
const PATTERNS = Object.keys(BACKDROPS).filter((id) => BACKDROPS[id].kind === 'pattern');
const DEFAULT_GRADIENT = { from: '#ffd6a5', to: '#b9a4ff', angle: 135 };
type Gradient = typeof DEFAULT_GRADIENT;

const backdropKey = (b: Backdrop) =>
  `${b.kind}|${b.value ?? ''}|${b.mode}|${b.blur}|${b.live ? 'live' : ''}|${b.motion ?? ''}|${b.fade ?? ''}`;

/** The tab a backdrop opens on: a baked picture (media) is the Image tab's. */
const tabOf = (kind: BackdropKind): BackdropKind => (kind === 'media' ? 'image' : kind);

/**
 * A backdrop as written: `live` and `motion` only while live; a picture keeps its fade, a baked
 * one its provenance (WP-10.65), and only while it stays the same picture.
 */
function clean(b: Backdrop, before?: Backdrop): Backdrop {
  const out: Backdrop = { kind: b.kind, value: b.value, mode: b.mode, blur: b.blur };
  if (b.live && b.kind === 'gradient' && b.value && b.value in LIVE_PRESETS) {
    out.live = true;
    if (b.motion === 'slow') out.motion = 'slow';
  }
  const same = !before || (before.kind === b.kind && before.value === b.value);
  if ((b.kind === 'image' || b.kind === 'media') && same && b.fade !== undefined) out.fade = b.fade;
  if (b.kind === 'media' && same && b.fx) out.fx = b.fx;
  return out;
}

/** A backdrop drawn small: the layer at four times the size, scaled to a quarter. */
export function BackdropArt({
  backdrop,
  imageUrl,
  className,
}: {
  backdrop: Backdrop;
  imageUrl?: string | null;
  className?: string;
}) {
  const style: PageStyle = { ...DEFAULT_STYLE, backdrop: { ...backdrop, blur: 0 } };
  return (
    <span className={cn('style-art', className)} aria-hidden>
      <span className="style-art-layer">
        <span className="absolute inset-0" style={backdropCss(style, imageUrl) as CSSProperties} />
      </span>
    </span>
  );
}

/** The backdrop's name as the field shows it. */
export function backdropName(b: Backdrop, image: ImageChoice | null): string {
  if (b.kind === 'none') return t('page.style.backdropNone');
  if (b.kind === 'color') return b.value?.toUpperCase() ?? '';
  if (b.kind === 'image') return image?.title || t('page.style.backdropImage');
  if (b.kind === 'media') return t('page.fx.styledBackground');
  if (b.kind === 'gradient' && parseGradient(b.value)) return t('page.style.gradientCustom');
  return t(`page.backdrop.${b.value}`);
}

export function BackdropPicker({
  style,
  collection,
  onChange,
}: {
  style: PageStyle;
  /** This collection's pictures. */
  collection: ImageChoice[];
  onChange(backdrop: Backdrop): void;
}) {
  const { library } = useApp();
  const b = style.backdrop;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<BackdropKind>(b.kind === 'none' ? 'color' : tabOf(b.kind));
  // WP-10.65: the Image tab shows the picture's effects until "Change" asks for the grid.
  const [changing, setChanging] = useState(false);
  const effects = tab === 'image' && (b.kind === 'image' || b.kind === 'media') && !changing;
  const media = useMediaRow(b.kind === 'media' ? b.value : null);
  const mediaUrl = useMediaUrl(media, b.kind === 'media');
  const place = useFieldPlacement();
  const item = b.kind === 'image' && b.value ? library.index.byId.get(b.value) : undefined;
  const image = item ? imageChoice(item, library.assets) : null;
  const { url } = useAssetUrl(image?.thumb ?? null, b.kind === 'image');
  // The backdrop the next write builds on: the last one written here, until the page shows a
  // different one (the write landing, an undo, another browser's change).
  const latest = useRef(b);
  const seen = useRef(backdropKey(b));
  if (seen.current !== backdropKey(b)) {
    seen.current = backdropKey(b);
    latest.current = b;
  }
  const write = (change: Partial<Backdrop>) => {
    const next = clean({ ...latest.current, ...change }, latest.current);
    latest.current = next;
    onChange(next);
  };
  const liveCapable = b.kind === 'gradient' && !!b.value && b.value in LIVE_PRESETS;
  const set = (kind: BackdropKind, value: string | null) => write({ kind, value });
  const own = b.kind === 'gradient' ? parseGradient(b.value) : null;
  const [gradient, setGradient] = useState<Gradient>(own ?? DEFAULT_GRADIENT);
  const gradientNow = useRef(gradient);
  // An undo or another browser's change shows in the custom gradient's controls.
  const ownValue = own ? customGradient(own) : null;
  useEffect(() => {
    const g = parseGradient(ownValue);
    if (g) {
      gradientNow.current = g;
      setGradient(g);
    }
  }, [ownValue]);
  // A change to one part of the custom gradient keeps the newest other parts, even from a color
  // that settles after a direction was clicked.
  const writeGradient = (change: Partial<Gradient>) => {
    const g = { ...gradientNow.current, ...change };
    gradientNow.current = g;
    setGradient(g);
    set('gradient', customGradient(g));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) place.measure();
        setOpen(o);
        if (o) setTab(b.kind === 'none' ? tab : tabOf(b.kind));
        if (o) setChanging(false);
        // A write that never landed (it failed) is not built on once the popover opens again.
        if (o) latest.current = b;
      }}
    >
      <div className="style-field">
        <span className="style-field-label">{t('page.style.backdrop')}</span>
        <PopoverTrigger asChild>
          <button
            ref={place.ref}
            type="button"
            className="style-field-button"
            aria-label={t('page.style.fieldValue', {
              label: t('page.style.backdrop'),
              value: backdropName(b, image),
            })}
          >
            {b.kind === 'none' ? (
              <span className="style-dot style-dot-none" aria-hidden />
            ) : (
              <BackdropArt
                backdrop={b}
                imageUrl={b.kind === 'media' ? mediaUrl : url}
                className="style-dot"
              />
            )}
            <span className={cn('truncate', b.kind === 'none' && 'text-muted')}>
              {backdropName(b, image)}
            </span>
          </button>
        </PopoverTrigger>
      </div>
      {liveCapable && (
        <>
          <label className="style-field cursor-pointer" data-live-row="">
            <span className="min-w-0">
              <span className="style-field-label flex items-center gap-1.5">
                <Sparkles className="size-3.5 text-mark" aria-hidden />
                {t('customize.live')}
              </span>
              <span className="block text-[11.5px] leading-snug text-muted">
                {t('customize.liveHint')}
              </span>
            </span>
            <Switch
              checked={!!b.live}
              onCheckedChange={(on) => write({ live: on ? true : undefined, motion: undefined })}
              aria-label={t('customize.live')}
            />
          </label>
          {b.live && (
            <div className="style-field" data-motion-row="">
              <span className="style-field-label">{t('customize.motion')}</span>
              <Segmented
                type="single"
                value={b.motion ?? 'calm'}
                onValueChange={(v) => v && write({ motion: v === 'slow' ? 'slow' : undefined })}
                aria-label={t('customize.motion')}
              >
                <SegmentedItem value="calm">{t('customize.motion.calm')}</SegmentedItem>
                <SegmentedItem value="slow">{t('customize.motion.slow')}</SegmentedItem>
              </Segmented>
            </div>
          )}
        </>
      )}
      <PopoverContent
        {...place.content}
        collisionPadding={12}
        className="flex max-h-[min(620px,var(--radix-popover-content-available-height))] w-[300px] flex-col p-0"
        aria-label={t('page.style.backdrop')}
      >
        <div className="px-3 pt-3 pb-2.5">
          <Segmented
            type="single"
            value={tab}
            onValueChange={(v) => v && setTab(v as BackdropKind)}
            aria-label={t('page.style.backdropKind')}
            className="flex w-full"
          >
            {TABS.map((k) => (
              <SegmentedItem key={k} value={k} className="flex-1 px-1 text-[11.5px]">
                {t(`page.style.kind.${k}`)}
              </SegmentedItem>
            ))}
          </Segmented>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {tab === 'none' && (
            <button
              type="button"
              className="style-none-choice"
              aria-pressed={b.kind === 'none'}
              onClick={() => set('none', null)}
            >
              <Ban className="size-5 text-muted" aria-hidden />
              <span className="text-[12.5px] font-medium">{t('page.style.backdropNone')}</span>
              <span className="text-[11.5px] text-muted">{t('page.style.backdropNoneHint')}</span>
            </button>
          )}
          {tab === 'color' && (
            <div className="space-y-3">
              <SwatchGrid
                colors={BACKDROP_COLORS}
                value={b.kind === 'color' ? b.value : null}
                onPick={(c) => set('color', c)}
                label={t('page.style.kind.color')}
              />
              <CustomColor
                value={b.kind === 'color' ? b.value : null}
                onPick={(c) => set('color', c)}
                label={t('page.style.custom')}
              />
            </div>
          )}
          {tab === 'gradient' && (
            <div className="space-y-3">
              <ArtGrid
                ids={GRADIENTS}
                value={b.kind === 'gradient' ? b.value : null}
                kind="gradient"
                onPick={(id) => set('gradient', id)}
              />
              <div className="rounded-xl border border-line p-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-semibold">
                    {t('page.style.gradientCustom')}
                  </span>
                  <button
                    type="button"
                    className="style-gradient-preview"
                    aria-label={t('page.style.gradientApply')}
                    aria-pressed={!!own}
                    onClick={() => writeGradient({})}
                    style={{
                      background: `linear-gradient(${gradient.angle}deg, ${gradient.from}, ${gradient.to})`,
                    }}
                  >
                    {own && <Check className="size-3.5" aria-hidden />}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className="mb-1 text-[11px] text-muted">{t('page.style.gradientFrom')}</p>
                    <CustomColor
                      value={gradient.from}
                      onPick={(from) => writeGradient({ from })}
                      label={t('page.style.gradientFrom')}
                    />
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] text-muted">{t('page.style.gradientTo')}</p>
                    <CustomColor
                      value={gradient.to}
                      onPick={(to) => writeGradient({ to })}
                      label={t('page.style.gradientTo')}
                    />
                  </div>
                </div>
                <p className="mt-2.5 mb-1 text-[11px] text-muted">
                  {t('page.style.gradientDirection')}
                </p>
                <div
                  role="group"
                  aria-label={t('page.style.gradientDirection')}
                  className="grid grid-cols-8 gap-1"
                  onKeyDown={gridKeys}
                >
                  {GRADIENT_ANGLES.map(({ angle, arrow }) => (
                    <button
                      key={angle}
                      type="button"
                      data-grid-cell=""
                      className="style-angle"
                      aria-label={t('page.style.angle', { angle })}
                      aria-pressed={!!own && gradient.angle === angle}
                      onClick={() => writeGradient({ angle })}
                    >
                      {arrow}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {tab === 'pattern' && (
            <ArtGrid
              ids={PATTERNS}
              value={b.kind === 'pattern' ? b.value : null}
              kind="pattern"
              onPick={(id) => set('pattern', id)}
            />
          )}
          {effects ? (
            <BackgroundEffectPanel
              key={`${b.kind}:${b.value}`}
              style={style}
              onChange={(next) => {
                latest.current = next;
                onChange(next);
              }}
              onChangePicture={() => setChanging(true)}
              onSaved={() => setOpen(false)}
            />
          ) : (
            tab === 'image' && (
              <ImageGrid
                collection={collection}
                value={b.kind === 'image' ? b.value : null}
                onPick={(c) => {
                  set('image', c.item.id);
                  setChanging(false);
                }}
                label={t('page.style.kind.image')}
              />
            )
          )}
        </div>
        {/* The effect panel has its own "Fade into page colour" (it sets the mode): no second one. */}
        {b.kind !== 'none' && !effects && (
          <div className="flex items-center gap-3 border-t border-line px-3 py-2.5">
            <Segmented
              type="single"
              value={b.mode}
              onValueChange={(v) => v && write({ mode: v === 'faded' ? 'faded' : 'immersive' })}
              aria-label={t('page.style.mode')}
            >
              <SegmentedItem value="immersive">{t('page.style.immersive')}</SegmentedItem>
              <SegmentedItem value="faded">{t('page.style.faded')}</SegmentedItem>
            </Segmented>
            <label className="ml-auto flex items-center gap-2 text-[12px] text-ink">
              {t('page.style.blur')}
              <Switch
                checked={b.blur > 0}
                onCheckedChange={(on) => write({ blur: on ? BLUR_ON : 0 })}
                aria-label={t('page.style.blur')}
              />
            </label>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ArtGrid({
  ids,
  value,
  kind,
  onPick,
}: {
  ids: string[];
  value: string | null;
  kind: 'gradient' | 'pattern';
  onPick(id: string): void;
}) {
  return (
    <div
      role="group"
      aria-label={t(`page.style.kind.${kind}`)}
      className="style-art-grid"
      onKeyDown={gridKeys}
    >
      {ids.map((id) => {
        const on = value === id;
        return (
          <Tip key={id} label={t(`page.backdrop.${id}`)} side="top">
            <button
              type="button"
              data-grid-cell=""
              data-backdrop-choice={id}
              className="style-art-cell pressable"
              aria-pressed={on}
              aria-label={t(`page.backdrop.${id}`)}
              onClick={() => onPick(id)}
            >
              <BackdropArt
                backdrop={{ kind, value: id, mode: 'immersive', blur: 0 }}
                className="absolute inset-0"
              />
              {on && (
                <span className="style-image-check" aria-hidden>
                  <Check className="size-3" />
                </span>
              )}
              {id in LIVE_PRESETS && (
                <span className="look-live-badge" aria-hidden>
                  <Sparkles className="size-2.5" />
                </span>
              )}
              <span className="style-art-name" data-dark={BACKDROPS[id].dark ? '' : undefined}>
                {t(`page.backdrop.${id}`)}
              </span>
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

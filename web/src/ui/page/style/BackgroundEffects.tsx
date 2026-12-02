// A page background picture with an effect (WP-10.65, ADR-0021 §4; the approved mockup, Design
// artifact "Image Effects Editor", Background artboard): the picture it comes from and "Change",
// tiles of it in Photo, Dither, Halftone, Noisy, ASCII and Bitmap drawn in the page's own ink and
// paper, "Pattern size", "Fade into page colour", a live line that says whether the page's text
// still reads on it, and "Save background". The page behind shows the choice while the picker is
// open. The check is the WCAG contrast of the page's text colour on the picture's mean colour
// once faded into the paper, as the page draws it (the wash over the picture); under 4.5:1 it
// says to fade more.
import { uuid7 } from '@saver/extension/sync/hlc';
import { useEffect, useMemo, useState } from 'react';
import {
  BACKGROUND_EFFECTS,
  FADE,
  PATTERN_SIZE,
  backgroundChoiceOf,
  backgroundSpec,
  pageInks,
  photoBackdrop,
  readability,
  saveStyledBackground,
  type BackgroundEffect,
} from '@/core/page/page_effects';
import type { Backdrop, PageStyle } from '@/core/page/style';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Slider } from '@/ui/kit/controls';
import { AssetImage } from '@/ui/library/media';
import { bakeEffect } from '@/workers/effects_client';
import { usePage } from '../context';
import { FxTile, NotSaved, attachThroughRun } from './FxTiles';
import {
  pageText,
  setPagePreview,
  themeInks,
  useBackgroundPicture,
  usePictureBlob,
  useRendered,
} from './pageFx';

const TILE_LABEL: Record<BackgroundEffect, () => string> = {
  none: () => t('page.fx.tile.photo'),
  dither: () => t('page.fx.tile.dither'),
  halftone: () => t('page.fx.tile.halftone'),
  noisy_halftone: () => t('page.fx.tile.noisy_halftone'),
  ascii: () => t('page.fx.tile.ascii'),
  bitmap: () => t('page.fx.tile.bitmap'),
};

const PREVIEW_SIDE = 1000;

/** The fade a backdrop is drawn with now, in percent. */
const fadeOf = (b: Backdrop) => (b.mode === 'faded' ? (b.fade ?? 72) : (b.fade ?? FADE.default));

export function BackgroundEffectPanel({
  style,
  onChange,
  onChangePicture,
  onSaved,
}: {
  style: PageStyle;
  /** Writes a backdrop (Photo: the item itself, faded). */
  onChange(backdrop: Backdrop): void;
  /** "Change": back to the picture grid. */
  onChangePicture(): void;
  onSaved?(): void;
}) {
  const { run } = usePage();
  const { notify, sync } = useApp();
  const b = style.backdrop;
  const saved = b.kind === 'media' ? backgroundChoiceOf(b.fx?.spec) : null;
  const [effect, setEffect] = useState<BackgroundEffect>(saved?.effect ?? 'none');
  const [scale, setScale] = useState<number>(saved?.scale ?? PATTERN_SIZE.default);
  const [fade, setFade] = useState<number>(fadeOf(b));
  const [busy, setBusy] = useState(false);
  const picture = useBackgroundPicture(style);
  const source = usePictureBlob(picture);
  const { docColor, textColor, accent } = style;
  const inks = useMemo(
    () => pageInks({ docColor, textColor, accent }, themeInks()),
    [docColor, textColor, accent],
  );
  const spec = backgroundSpec(effect, { scale, inks });
  const shown = useRendered(source, spec, PREVIEW_SIDE, inks.paper, true);
  const read = shown
    ? readability({ text: pageText(style), average: shown.average, paper: inks.paper, fade })
    : null;

  useEffect(() => {
    setPagePreview('background', shown ? { url: shown.url, fade } : null);
  }, [shown, fade]);
  useEffect(() => () => setPagePreview('background', null), []);

  const itemId = picture?.from.kind === 'item' ? picture.from.id : null;
  const canSave = !busy && (spec ? source !== null && picture !== null : itemId !== null);

  const save = async () => {
    if (!picture) return;
    setBusy(true);
    try {
      if (!spec) {
        if (itemId) onChange(photoBackdrop(itemId, fade));
        onSaved?.();
        return;
      }
      await saveStyledBackground(attachThroughRun(run), {
        id: uuid7(),
        source: source!,
        from: picture.from,
        spec,
        fade,
        bake: (blob, s) => bakeEffect(blob, s),
      });
      void sync.sync().catch(() => undefined);
      onSaved?.();
    } catch (e) {
      if (!(e instanceof NotSaved)) notify(t('page.fx.backgroundFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-background-effects="">
      <div className="flex items-center gap-3">
        <AssetImage
          asset={picture && !picture.media ? picture.row : null}
          media={picture?.media ? picture.row : null}
          className="size-11 shrink-0 rounded-lg"
          alt=""
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[14px] font-semibold">{t('page.fx.background')}</span>
          <span className="truncate text-[12px] text-muted">
            {picture?.title ? t('page.fx.from', { name: picture.title }) : t('page.fx.fromPicture')}
          </span>
        </div>
        <Button className="h-8 px-2.5 text-[12.5px]" onClick={onChangePicture}>
          {t('page.fx.change')}
        </Button>
      </div>
      <div
        role="group"
        aria-label={t('page.fx.effects')}
        className="grid grid-cols-3 gap-x-2 gap-y-2.5"
      >
        {BACKGROUND_EFFECTS.map((id) => (
          <FxTile
            key={id}
            id={id}
            label={TILE_LABEL[id]()}
            picked={id === effect}
            onPick={() => setEffect(id)}
            source={source}
            spec={backgroundSpec(id, { scale, inks })}
            under={inks.paper}
            height={56}
          />
        ))}
      </div>
      <Range
        label={t('page.fx.patternSize')}
        text={t('page.style.px', { value: scale })}
        min={PATTERN_SIZE.min}
        max={PATTERN_SIZE.max}
        value={scale}
        onChange={setScale}
        disabled={effect === 'none'}
      />
      <Range
        label={t('page.fx.fade')}
        text={t('page.fx.percent', { value: fade })}
        min={FADE.min}
        max={FADE.max}
        value={fade}
        onChange={setFade}
      />
      <div
        role="status"
        className="fx-read"
        data-readability={read ? (read.ok ? 'ok' : 'low') : undefined}
        data-ratio={read ? read.ratio.toFixed(2) : undefined}
      >
        <span aria-hidden className="fx-read-dot" />
        <span>
          {!read
            ? t('page.fx.checking')
            : read.ok
              ? t('page.fx.readable', { ratio: read.ratio.toFixed(1) })
              : t('page.fx.unreadable', { ratio: read.ratio.toFixed(1) })}
        </span>
      </div>
      <Button
        variant="accent"
        className="h-10 w-full text-[14px]"
        disabled={!canSave}
        onClick={() => void save()}
        data-save-background=""
      >
        {busy ? t('page.fx.saving') : t('page.fx.saveBackground')}
      </Button>
    </div>
  );
}

function Range({
  label,
  text,
  min,
  max,
  value,
  onChange,
  disabled,
}: {
  label: string;
  text: string;
  min: number;
  max: number;
  value: number;
  onChange(v: number): void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between text-[13px]">
        <span>{label}</span>
        <span className="font-mono text-[12px] text-muted tabular-nums">{text}</span>
      </div>
      <Slider
        min={min}
        max={max}
        step={1}
        value={[value]}
        onValueChange={([v]) => onChange(v)}
        aria-label={label}
        thumbLabel={label}
        valueText={text}
        disabled={disabled}
      />
    </div>
  );
}

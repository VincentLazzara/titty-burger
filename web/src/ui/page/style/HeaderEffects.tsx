// A page header's Effect tab (WP-10.65, ADR-0021 §4; the approved mockup, Design artifact "Image
// Effects Editor", Header artboard): tiles of the header picture in Plain, Halftone, Riso, Noisy,
// Dither and Overprint, the page's own colours or riso inks, one size, and "Save header". The
// band above the title shows the picked effect while the tab is open. Saving bakes the effect from
// the picture the header was made from (never from a baked one, so effects do not stack), writes
// a new collection_media row and points the page at it; the old header row is kept. Plain shows
// that source picture again.
//
// "Open full editor" (the mockup's second button) is left out: the item effects editor
// (EffectsEditor.tsx) edits an item's picture and saves an item version, and a page header is not
// an item, so it does not fit without reshaping that editor.
import { uuid7 } from '@saver/extension/sync/hlc';
import { useEffect, useMemo, useState } from 'react';
import {
  HEADER_EFFECTS,
  HEADER_SIZE,
  RISO_DOTS,
  headerChoiceOf,
  headerSpec,
  pageInks,
  saveStyledHeader,
  sizeIsGrain,
  type HeaderEffect,
  type InkMode,
} from '@/core/page/page_effects';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Segmented, SegmentedItem, Slider } from '@/ui/kit/controls';
import { bakeEffect } from '@/workers/effects_client';
import { usePage } from '../context';
import { FxTile, attachThroughRun, NotSaved } from './FxTiles';
import { setPagePreview, themeInks, useHeaderPicture, usePictureBlob, useRendered } from './pageFx';

const TILE_LABEL: Record<HeaderEffect, () => string> = {
  none: () => t('page.fx.tile.plain'),
  halftone: () => t('page.fx.tile.halftone'),
  riso: () => t('page.fx.tile.riso'),
  noisy_halftone: () => t('page.fx.tile.noisy_halftone'),
  dither: () => t('page.fx.tile.dither'),
  overprint: () => t('page.fx.tile.overprint'),
};

/** The band's preview: the REF_SIDE render the size control is measured against. */
const PREVIEW_SIDE = 1000;

export function HeaderEffectPanel({ onSaved }: { onSaved?(): void }) {
  const { style, run } = usePage();
  const { notify, sync } = useApp();
  const saved = headerChoiceOf(style.coverFx?.spec);
  const [effect, setEffect] = useState<HeaderEffect>(saved?.effect ?? 'none');
  const [mode, setMode] = useState<InkMode>(saved?.mode ?? 'page');
  const [size, setSize] = useState<number>(saved?.size ?? HEADER_SIZE.default);
  const [busy, setBusy] = useState(false);
  const picture = useHeaderPicture(style);
  const source = usePictureBlob(picture);
  const { docColor, textColor, accent } = style;
  const inks = useMemo(
    () => pageInks({ docColor, textColor, accent }, themeInks()),
    [docColor, textColor, accent],
  );
  const spec = headerSpec(effect, { mode, size, inks });
  const shown = useRendered(source, spec, PREVIEW_SIDE, inks.paper, true);
  const sizeLabel = sizeIsGrain(effect) ? t('page.fx.grainSize') : t('page.fx.dotSize');

  // The band shows the choice while the tab is open; closing it puts the header back.
  useEffect(() => {
    setPagePreview('header', shown ? { url: shown.url } : null);
  }, [shown]);
  useEffect(() => () => setPagePreview('header', null), []);

  if (!picture) {
    return <p className="style-empty text-[12.5px] text-muted">{t('page.fx.noHeader')}</p>;
  }

  // Plain shows the source again: possible only when the header on show was made from one that
  // this browser still finds (useHeaderPicture resolved it), never a deleted row.
  const from = style.coverFx?.source;
  const restorable =
    (from?.kind === 'item' || from?.kind === 'media') &&
    picture.from.kind === from.kind &&
    picture.from.id === from.id;
  const canSave = !busy && (spec ? source !== null : restorable);

  const save = async () => {
    setBusy(true);
    try {
      if (!spec) {
        const patch =
          from?.kind === 'item'
            ? { cover: from.id }
            : from?.kind === 'media'
              ? { cover_media: from.id }
              : null;
        if (patch && (await run((ed) => ed.setStyle(patch).then(() => true)))) onSaved?.();
        return;
      }
      await saveStyledHeader(attachThroughRun(run), {
        id: uuid7(),
        source: source!,
        from: picture.from,
        spec,
        bake: (blob, s) => bakeEffect(blob, s),
      });
      void sync.sync().catch(() => undefined);
      onSaved?.();
    } catch (e) {
      // A failed write was already told (run notifies); a failed bake is told here.
      if (!(e instanceof NotSaved)) notify(t('page.fx.headerFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-header-effects="">
      <div
        role="group"
        aria-label={t('page.fx.effects')}
        className="grid grid-cols-3 gap-x-2 gap-y-2.5"
      >
        {HEADER_EFFECTS.map((id) => (
          <FxTile
            key={id}
            id={id}
            label={TILE_LABEL[id]()}
            picked={id === effect}
            onPick={() => setEffect(id)}
            source={source}
            spec={headerSpec(id, { mode, size, inks })}
            under={inks.paper}
          />
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-[13px]">{t('page.fx.colours')}</span>
        <Segmented
          type="single"
          value={mode}
          onValueChange={(v) => v && setMode(v as InkMode)}
          aria-label={t('page.fx.colours')}
          className="flex w-full"
        >
          <SegmentedItem value="page" className="flex-1 gap-1.5" data-ink-mode="page">
            <Dots colors={[inks.accent, inks.ink, inks.paper]} />
            {t('page.fx.inks.page')}
          </SegmentedItem>
          <SegmentedItem value="riso" className="flex-1 gap-1.5" data-ink-mode="riso">
            <Dots colors={[...RISO_DOTS]} />
            {t('page.fx.inks.riso')}
          </SegmentedItem>
        </Segmented>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between text-[13px]">
          <span>{sizeLabel}</span>
          <span className="font-mono text-[12px] text-muted tabular-nums">
            {t('page.style.px', { value: size })}
          </span>
        </div>
        <Slider
          min={HEADER_SIZE.min}
          max={HEADER_SIZE.max}
          step={1}
          value={[size]}
          onValueChange={([v]) => setSize(v)}
          aria-label={sizeLabel}
          thumbLabel={sizeLabel}
          valueText={t('page.style.px', { value: size })}
          disabled={effect === 'none'}
        />
      </div>
      <p className="m-0 text-[12px] leading-[1.45] text-muted">
        {effect === 'none' && restorable ? t('page.fx.plainHint') : t('page.fx.headerHint')}
      </p>
      <Button
        variant="accent"
        className="h-[38px] w-full"
        disabled={!canSave}
        onClick={() => void save()}
        data-save-header=""
      >
        {busy ? t('page.fx.saving') : t('page.fx.saveHeader')}
      </Button>
    </div>
  );
}

/** Overlapping ink dots, as the mockup's colour choices show them. */
export function Dots({ colors }: { colors: string[] }) {
  return (
    <span className="inline-flex pl-[3px]" aria-hidden>
      {colors.map((c, i) => (
        <span
          key={i}
          className="-ml-[3px] size-2.5 rounded-full ring-[1.5px] ring-surface"
          style={{ background: c }}
        />
      ))}
    </span>
  );
}

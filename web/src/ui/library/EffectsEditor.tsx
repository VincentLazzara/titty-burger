// The effects editor sheet (WP-10.64, ADR-0021 §3), from the approved mockups (Design artifact
// "Image Effects Editor", 2026-11-15: Main on a desktop, Phone below 720 px). It bakes a print or
// screen effect into a new version of the item's picture; the original never changes.
//
// - The preview renders the effect at about 1000 px in the effects worker (effects_client), 60 ms
//   after the last change; each new render aborts the one before (latest wins). "Compare with
//   original" lays the original over the left part of it; "Show original" shows all of it.
// - The effect grid shows the item's own picture in each effect's first preset. The small renders
//   run one at a time, after the first preview, so they never hold it up.
// - Presets are pills with their ink dots. Changing a control or an ink makes the spec "Custom"
//   (preset null) unless the result is exactly a preset again. Each effect keeps its own settings
//   while the user looks at another one, as in the mockup.
// - Controls come from the registry: a range is a slider whose value reads in its unit (px at a
//   1000 px long side, degrees, a percentage, a number); a choice is a segmented control. A
//   control's name is `effects.control.<effect>.<key>` when the mockup names it for that effect
//   ("Dot size", "Grain size"), else `effects.control.<key>`.
// - Ink and paper slots with the INKS library, for every effect but CRT.
// - "From: Original | Cut-out" when the item has a cut-out: the version the effect is made from
//   (its source_asset_id). The cut-out is the one the strip calls Cut-out (the card image).
// - Save bakes at most 2048 px (bakeEffect), saves it as an `effect` asset (data/versions.ts), waits
//   until the server marks it uploaded, then shows it on the card (items.shown_asset_id: the
//   server refuses a pending asset). Undo puts back the previous shown_asset_id; the version stays.
// - Esc closes, asking first only when the settings changed and nothing was saved; the Radix
//   dialog traps focus. Motion follows the app's reduced-motion rule (styles.css).
import type { Row } from '@saver/extension/sync/merge';
import { Check, Eye, LoaderCircle, X } from 'lucide-react';
import { Dialog as D } from 'radix-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { EFFECTS, INKS, effectDef, presetSpec, readSpec } from '@/core/effects/registry';
import type {
  EffectControl,
  EffectId,
  EffectParams,
  EffectSpec,
  RangeControl,
  Rgba,
} from '@/core/effects/types';
import { addEffectVersion, setShownAsset, waitUploaded } from '@/data/versions';
import { cn } from '@/lib/cn';
import { hasMessage, t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Slider } from '@/ui/kit/controls';
import { Tip } from '@/ui/kit/popover';
import { Segmented } from '@/ui/kit/segmented';
import { bakeEffect, disposeEffectsWorker, renderEffectPreview } from '@/workers/effects_client';
import { ConfirmDialog, type ConfirmRequest } from './ConfirmDialog';
import { effectsEditor, type EditorRequest } from './effects_editor';
import { useAssetUrl } from './media';
import { act } from './organize/errors';
import { effectName, versionsOf } from './versions';

/** The preview's long side (REF_SIDE: what the size controls are measured against). */
export const PREVIEW_SIDE = 1000;
/** A grid tile's long side: twice its 113 px for a sharp tile on a 2x screen. */
export const THUMB_SIDE = 240;
/** The longest side of a saved version (ADR-0021 §3). */
export const BAKE_SIDE = 2048;
/** The pause after a change before the preview renders. */
export const PREVIEW_DELAY_MS = 60;
/** How long Save waits for the upload before it says the version is still uploading. */
export const UPLOAD_WAIT_MS = 90_000;
/** Below this width the phone layout (the Phone mockup). */
export const PHONE_QUERY = '(max-width: 719px)';
/** The effect a new sheet starts on (the mockup's). */
const FIRST: EffectId = 'riso';

type Picture = ImageBitmap | Rgba;
type SourceKey = 'original' | 'cutout';

type Phase =
  | { kind: 'idle' }
  | { kind: 'rendering' }
  | { kind: 'uploading' }
  | { kind: 'saved'; name: string; assetId: string; previous: string | null }
  | { kind: 'pending'; name: string }
  | { kind: 'error'; message: string };

const isAbort = (e: unknown) =>
  (e instanceof DOMException || e instanceof Error) && e.name === 'AbortError';

/**
 * The same settings, whatever order their keys are in: a spec read back from the server comes
 * through jsonb, which reorders object keys, so a Remake whose controls are moved back to a preset
 * must still match it (review of WP-10.64).
 */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
        )
      : v;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Frees a worker render's GPU memory (an ImageBitmap; plain RGBA needs nothing). */
const release = (image: Picture | null | undefined) => {
  if (image && 'close' in image) image.close();
};

/** A control's name: the mockup's per-effect name when there is one. */
export function controlLabel(effect: EffectId, key: string): string {
  const own = `effects.control.${effect}.${key}`;
  return hasMessage(own) ? t(own) : t(`effects.control.${key}`);
}

const decimals = (step: number) => (String(step).split('.')[1] ?? '').length;

/** How a range control's value reads: "9 px", "45°", "70%", "1.15". */
export function formatValue(control: RangeControl, value: number): string {
  switch (control.unit) {
    case 'px':
      return t('effects.unit.px', { value: value.toFixed(decimals(control.step)) });
    case 'deg':
      return t('effects.unit.deg', { value: Math.round(value) });
    case 'pct':
      return t('effects.unit.pct', { value: Math.round(value * 100) });
    default:
      return t('effects.unit.num', { value: value.toFixed(2) });
  }
}

/** The preset whose params these are exactly, else null (Custom). */
function matchPreset(effect: EffectId, params: EffectParams): string | null {
  return effectDef(effect).presets.find((p) => same(p.params, params))?.id ?? null;
}

/** A preset pill's dots: its inks then its paper; CRT its tint, else red, green and blue. */
function presetDots(effect: EffectId, params: EffectParams): string[] {
  if (!effectDef(effect).usesInks) {
    return typeof params.tint === 'string' ? [params.tint] : ['#e34b4b', '#4bd56a', '#3a7bd5'];
  }
  return [...(params.inks ?? []), ...(params.paper ? [params.paper] : [])];
}

function useMedia(query: string): boolean {
  const get = () => typeof matchMedia === 'function' && matchMedia(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const change = () => setOn(m.matches);
    change();
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}

/** Draws a render (an ImageBitmap from the worker, or plain RGBA) into a canvas. */
function Pixels({
  image,
  label,
  className,
  ...data
}: {
  image: Picture | null;
  label?: string;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !image) return;
    canvas.width = image.width;
    canvas.height = image.height;
    let ctx: CanvasRenderingContext2D | null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    try {
      if ('data' in image) {
        const data = new Uint8ClampedArray(image.data);
        ctx.putImageData(new ImageData(data, image.width, image.height), 0, 0);
      } else {
        ctx.drawImage(image, 0, 0);
      }
    } catch {
      // A bitmap already released for a newer render: that render draws next.
    }
  }, [image]);
  return (
    <canvas
      ref={ref}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={className}
      {...data}
    />
  );
}

/** The sheet the version strip opens; mounted once in the signed-in tab. */
export function EffectsEditorHost() {
  const [request, setRequest] = useState<EditorRequest | null>(() => effectsEditor.current());
  useEffect(() => {
    const off = effectsEditor.subscribe(setRequest);
    // Signing out unmounts the tab's views: a sheet left open must not reopen for the next account.
    return () => {
      off();
      effectsEditor.close();
      // And the worker goes with the account: its decoded pictures are this account's.
      disposeEffectsWorker();
    };
  }, []);
  if (!request) return null;
  return (
    <EffectsEditorSheet key={request.key} request={request} onClose={() => effectsEditor.close()} />
  );
}

export function EffectsEditorSheet({
  request,
  onClose,
}: {
  request: EditorRequest;
  onClose(): void;
}) {
  const { account, cache, library, notify, sync } = useApp();
  const itemId = String(request.item.id);
  const item = library.index?.byId?.get(itemId) ?? request.item;
  const assets = library.assets.get(itemId);
  const phone = useMedia(PHONE_QUERY);

  // The versions an effect can be made from: the original and, when there is one, the cut-out.
  const versions = useMemo(() => versionsOf(item, assets), [item, assets]);
  const sources = useMemo(() => {
    const out: Partial<Record<SourceKey, Row>> = {};
    for (const v of versions) {
      if (v.kind === 'original' || v.kind === 'cutout') out[v.kind] ??= v.asset;
    }
    return out;
  }, [versions]);

  // Where the sheet starts: the version's own settings (Remake), else the first effect's first
  // preset; from the version's source when it is the cut-out, else from the original.
  const [start] = useState(() => {
    const spec = (request.from && readSpec(request.from.edit_params)) || presetSpec(FIRST);
    const from = request.from?.source_asset_id;
    const role = (assets ?? []).find((a) => a.id === from)?.role;
    const source: SourceKey =
      from && (sources.cutout?.id === from || role === 'cutout' || role === 'polished')
        ? 'cutout'
        : 'original';
    return { spec, source: sources[source] ? source : ('original' as SourceKey) };
  });
  const [spec, setSpec] = useState<EffectSpec>(start.spec);
  const [source, setSource] = useState<SourceKey>(start.source);
  const [saved, setSaved] = useState<{ spec: EffectSpec; source: SourceKey }>(start);
  const [kept, setKept] = useState<Partial<Record<EffectId, EffectSpec>>>({});
  const [slot, setSlot] = useState(0);
  const [split, setSplit] = useState(0);
  const [hold, setHold] = useState(false);
  const [more, setMore] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  /** The sheet's element: tips are drawn inside it (a modal dialog hides the rest of the page). */
  const [content, setContent] = useState<HTMLDivElement | null>(null);

  const sourceAsset = sources[source] ?? sources.original ?? null;
  const def = effectDef(spec.effect);
  const name = effectName(spec.effect, spec.preset);
  const busy = phase.kind === 'rendering' || phase.kind === 'uploading';
  const dirty = !same(spec, saved.spec) || source !== saved.source;

  // The source picture's bytes: this browser's own copy, else the display cache.
  const [blob, setBlob] = useState<Blob | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);
  useEffect(() => {
    if (!sourceAsset) {
      setSourceFailed(true);
      return;
    }
    let alive = true;
    setBlob(null);
    setSourceFailed(false);
    const mime = (sourceAsset.mime as string) || 'image/png';
    void (async () => {
      try {
        const local = await account.store?.getBytes(String(sourceAsset.id)).catch(() => null);
        const bytes = local
          ? new Blob([local as Uint8Array<ArrayBuffer>], { type: mime })
          : await cache.blob({
              sha256: sourceAsset.sha256 as string,
              bucket: sourceAsset.bucket as string,
              storage_path: sourceAsset.storage_path as string,
              mime,
            });
        if (alive) setBlob(bytes);
      } catch {
        if (alive) setSourceFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [account, cache, sourceAsset]);

  // The preview: 60 ms after the last change, the newest render only.
  const [preview, setPreview] = useState<Picture | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  // The bitmap on show: each new one releases the one before (a 1000 px render is 4 MB of GPU
  // memory, one per slider step), and closing the sheet releases the last.
  const live = useRef<Picture | null>(null);
  useEffect(
    () => () => {
      release(live.current);
      live.current = null;
    },
    [],
  );
  const specKey = JSON.stringify(spec);
  useEffect(() => {
    if (!blob) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      renderEffectPreview(blob, spec, PREVIEW_SIDE, ctrl.signal).then(
        (image) => {
          if (ctrl.signal.aborted) return release(image);
          setPreviewFailed(false);
          const before = live.current;
          live.current = image;
          setPreview(image);
          if (before !== image) release(before);
        },
        (e: unknown) => {
          if (!ctrl.signal.aborted && !isAbort(e)) setPreviewFailed(true);
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // `spec` is read through specKey: a new object with the same settings renders nothing new.
  }, [blob, specKey]);

  // The grid's tiles, one at a time once the first preview is up.
  const [thumbs, setThumbs] = useState<Partial<Record<EffectId, Picture>>>({});
  const warmed = preview !== null || previewFailed;
  useEffect(() => {
    if (!blob || !warmed) return;
    const ctrl = new AbortController();
    const made: Picture[] = [];
    setThumbs({});
    void (async () => {
      for (const e of EFFECTS) {
        if (ctrl.signal.aborted) return;
        try {
          const image = await renderEffectPreview(blob, presetSpec(e.id), THUMB_SIDE, ctrl.signal);
          if (ctrl.signal.aborted) return release(image);
          made.push(image);
          setThumbs((m) => ({ ...m, [e.id]: image }));
        } catch {
          // A tile that could not render stays blank; the preview says what went wrong.
        }
      }
    })();
    return () => {
      ctrl.abort();
      // Their canvases keep the pixels; the bitmaps can go.
      made.forEach(release);
    };
  }, [blob, warmed]);

  const { url: originalUrl } = useAssetUrl(sourceAsset);

  // -- edits ------------------------------------------------------------------------------
  const pickEffect = (id: EffectId) => {
    if (id === spec.effect) return;
    setKept((k) => ({ ...k, [spec.effect]: spec }));
    setSpec(kept[id] ?? presetSpec(id));
    setSlot(0);
    if (phase.kind !== 'idle' && !busy) setPhase({ kind: 'idle' });
  };
  const change = (params: EffectParams) => {
    setSpec({ ...spec, params, preset: matchPreset(spec.effect, params) });
    if (phase.kind !== 'idle' && !busy) setPhase({ kind: 'idle' });
  };
  const setParam = (key: string, value: number | string) =>
    change({ ...spec.params, [key]: value });
  const pickPreset = (id: string) => {
    setSpec(presetSpec(spec.effect, id));
    if (phase.kind !== 'idle' && !busy) setPhase({ kind: 'idle' });
  };
  const inks = def.usesInks ? (spec.params.inks ?? []) : [];
  const pickInk = (hex: string) => {
    const next = { ...spec.params, inks: [...inks] };
    if (slot >= inks.length) next.paper = hex;
    else next.inks[slot] = hex;
    change(next);
  };

  // -- closing ----------------------------------------------------------------------------
  const requestClose = () => {
    if (busy) return;
    if (!dirty) return onClose();
    setConfirm({
      title: t('effects.editor.discardTitle'),
      body: t('effects.editor.discardBody'),
      action: t('effects.editor.discard'),
      danger: true,
      resolve: (ok) => ok && onClose(),
    });
  };

  // -- saving -----------------------------------------------------------------------------
  const saving = useRef<AbortController | null>(null);
  useEffect(() => () => saving.current?.abort(), []);
  const save = async () => {
    if (!blob || !sourceAsset || busy) return;
    const ctrl = new AbortController();
    saving.current = ctrl;
    const made = { spec, source };
    const label = name;
    const previous = (item.shown_asset_id as string | null | undefined) ?? null;
    setPhase({ kind: 'rendering' });
    let baked: Awaited<ReturnType<typeof bakeEffect>>;
    try {
      baked = await bakeEffect(blob, spec, { maxSide: BAKE_SIDE, signal: ctrl.signal });
    } catch (e) {
      if (!ctrl.signal.aborted && !isAbort(e)) {
        setPhase({ kind: 'error', message: t('effects.editor.error.bake') });
      }
      return;
    }
    if (ctrl.signal.aborted) return;
    setPhase({ kind: 'uploading' });
    let assetId: string;
    try {
      assetId = await addEffectVersion(account, itemId, String(sourceAsset.id), baked, spec);
    } catch {
      setPhase({ kind: 'error', message: t('effects.editor.error.save') });
      return;
    }
    // Saved here: closing the sheet now would lose nothing.
    setSaved(made);
    let outcome: Awaited<ReturnType<typeof waitUploaded>>;
    try {
      outcome = await waitUploaded(account, sync, assetId, {
        timeoutMs: UPLOAD_WAIT_MS,
        signal: ctrl.signal,
      });
    } catch {
      return; // The sheet closed; the upload goes on in the sync loop.
    }
    if (outcome === 'failed') {
      setPhase({ kind: 'error', message: t('effects.editor.error.upload') });
      return;
    }
    if (outcome === 'timeout') {
      setPhase({ kind: 'pending', name: label });
      return;
    }
    try {
      await setShownAsset(account, itemId, assetId);
    } catch {
      setPhase({ kind: 'error', message: t('effects.editor.error.show') });
      return;
    }
    void sync.sync().catch(() => undefined);
    setPhase({ kind: 'saved', name: label, assetId, previous });
  };
  const undo = (previous: string | null) =>
    void act(notify, async () => {
      await setShownAsset(account, itemId, previous);
      void sync.sync().catch(() => undefined);
      notify(t('effects.editor.undone'));
      setPhase({ kind: 'idle' });
    });

  // -- pieces -----------------------------------------------------------------------------
  const shownSplit = hold ? 100 : split;
  const previewBox = (
    <div className="relative grid max-h-full max-w-full place-items-center">
      {preview ? (
        <div className="relative max-h-full max-w-full overflow-hidden rounded-xl shadow-[0_1px_2px_rgb(0_0_0/0.18),0_16px_40px_-16px_rgb(0_0_0/0.4)]">
          <Pixels
            image={preview}
            label={t('effects.editor.preview', { name })}
            data-effect-preview={spec.effect}
            className={cn(
              'block h-auto w-auto max-w-full',
              phone ? 'max-h-[268px]' : 'max-h-[min(580px,calc(100dvh-230px))]',
            )}
          />
          {shownSplit > 0 && originalUrl && (
            <>
              <img
                src={originalUrl}
                alt=""
                data-compare-original=""
                className="absolute inset-0 size-full"
                style={{ clipPath: `inset(0 ${100 - shownSplit}% 0 0)` }}
              />
              {shownSplit < 100 && (
                <span
                  aria-hidden
                  className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white"
                  style={{ left: `${shownSplit}%` }}
                />
              )}
            </>
          )}
        </div>
      ) : sourceFailed || previewFailed ? (
        <p className="max-w-[40ch] text-center text-[13px] text-muted" role="alert">
          {t('effects.editor.error.source')}
        </p>
      ) : (
        <LoaderCircle
          className="size-5 animate-spin text-muted"
          aria-label={t('effects.editor.loading')}
        />
      )}
    </div>
  );

  const sourceSwitch = sources.cutout ? (
    <div className="flex items-center gap-2 text-[13px] text-muted">
      <span aria-hidden>{t('effects.editor.from')}</span>
      <Segmented<SourceKey>
        size="sm"
        label={t('effects.editor.from')}
        value={source}
        onChange={(v) => !busy && setSource(v)}
        options={[
          { value: 'original', label: t('versions.original') },
          { value: 'cutout', label: t('versions.cutout') },
        ]}
      />
    </div>
  ) : null;

  const holdButton = (
    <button
      type="button"
      aria-pressed={hold}
      aria-label={phone ? t('effects.editor.showOriginal') : undefined}
      onClick={() => setHold((h) => !h)}
      data-show-original=""
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-[9px] text-[13px] transition-colors duration-(--dur-fast) focus-visible:outline-2 focus-visible:outline-accent',
        phone ? 'size-11' : 'h-9 border border-line px-3',
        hold ? 'bg-ink text-surface' : phone ? 'text-muted' : 'text-ink hover:bg-ink/6',
      )}
    >
      <Eye className="size-4" aria-hidden />
      {!phone && t('effects.editor.showOriginal')}
    </button>
  );

  const tiles = (
    <div
      role="group"
      aria-label={t('effects.editor.effect')}
      className={
        phone
          ? '-mx-4 flex gap-2.5 overflow-x-auto px-4 pt-1 pb-0.5'
          : 'grid grid-cols-3 gap-x-2.5 gap-y-3'
      }
    >
      {EFFECTS.map((e) => {
        const on = e.id === spec.effect;
        return (
          <button
            key={e.id}
            type="button"
            aria-pressed={on}
            data-effect-tile={e.id}
            onClick={() => pickEffect(e.id)}
            className={cn(
              'flex cursor-pointer flex-col gap-1.5 text-left outline-none',
              phone && 'w-[76px] shrink-0',
              on ? 'text-ink' : 'text-muted hover:text-ink',
            )}
          >
            <span
              className={cn(
                'block w-full overflow-hidden bg-surface-2 transition-shadow duration-(--dur-fast)',
                phone ? 'aspect-[76/56] rounded-lg' : 'aspect-[113/80] rounded-[9px]',
                on ? 'ring-2 ring-accent' : 'ring-1 ring-line/70',
                'in-focus-visible:ring-2 in-focus-visible:ring-accent/70',
              )}
            >
              <Pixels
                image={thumbs[e.id] ?? null}
                className="block size-full object-cover"
                data-thumb={thumbs[e.id] ? 'ready' : undefined}
              />
            </span>
            <span
              className={cn(
                'font-medium',
                phone ? 'text-[11.5px] leading-[1.2]' : 'text-[12.5px] leading-[1.3]',
              )}
            >
              {t(`effects.name.${e.id}`)}
            </span>
          </button>
        );
      })}
    </div>
  );

  const presets = (
    <div
      role="group"
      aria-label={t('effects.editor.preset')}
      className={phone ? '-mx-4 flex gap-2 overflow-x-auto px-4' : 'flex flex-wrap gap-2'}
    >
      {def.presets.map((p) => {
        const on = p.id === spec.preset;
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={on}
            data-preset={p.id}
            onClick={() => pickPreset(p.id)}
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center gap-2.5 rounded-full border text-[13px] whitespace-nowrap transition-colors duration-(--dur-fast) focus-visible:outline-2 focus-visible:outline-accent',
              phone ? 'h-9 px-3.5' : 'h-[34px] pr-[13px] pl-2.5',
              on
                ? 'border-ink bg-ink text-surface'
                : 'border-line bg-surface text-ink hover:border-ink/30',
            )}
          >
            {!phone && (
              <span aria-hidden className="inline-flex pl-[3px]">
                {presetDots(spec.effect, p.params).map((hex, i) => (
                  <span
                    key={i}
                    className={cn(
                      '-ml-[3px] size-[11px] rounded-full',
                      on
                        ? 'shadow-[0_0_0_1.5px_var(--ink)]'
                        : 'shadow-[0_0_0_1.5px_var(--surface)]',
                    )}
                    style={{ background: hex }}
                  />
                ))}
              </span>
            )}
            {t(`effects.preset.${spec.effect}.${p.id}`)}
          </button>
        );
      })}
      {spec.preset === null && (
        <span
          data-custom=""
          className="inline-flex h-[34px] shrink-0 items-center rounded-full border border-dashed border-accent px-[13px] text-[13px] text-ink"
        >
          {t('effects.editor.custom')}
        </span>
      )}
    </div>
  );

  const control = (c: EffectControl) => {
    const label = controlLabel(spec.effect, c.key);
    if (c.kind === 'choice') {
      const value = String(spec.params[c.key] ?? c.options[0]);
      return (
        <div key={c.key} className="flex flex-col gap-2" data-control={c.key}>
          <span className="text-[13px]" aria-hidden>
            {label}
          </span>
          <Segmented<string>
            label={label}
            value={value}
            onChange={(v) => setParam(c.key, v)}
            className="flex w-full [&>button]:flex-1"
            options={c.options.map((o) => ({
              value: o,
              label: t(`effects.option.${spec.effect}.${c.key}.${o}`),
            }))}
          />
        </div>
      );
    }
    const raw = spec.params[c.key];
    const value = typeof raw === 'number' ? raw : c.min;
    const text = formatValue(c, value);
    return (
      <div key={c.key} className="flex flex-col gap-1.5" data-control={c.key}>
        <div className="flex items-baseline justify-between text-[13px]">
          <span aria-hidden>{label}</span>
          <span className="font-mono text-[12px] text-muted tabular-nums" data-control-value="">
            {text}
          </span>
        </div>
        <Slider
          thumbLabel={label}
          valueText={text}
          min={c.min}
          max={c.max}
          step={c.step}
          value={[value]}
          onValueChange={([v]) => setParam(c.key, v)}
          className={phone ? 'h-7' : undefined}
        />
      </div>
    );
  };

  const slotCount = inks.length + 1;
  const slotOn = Math.min(slot, slotCount - 1);
  const slotColor = slotOn >= inks.length ? spec.params.paper : inks[slotOn];
  const inkPanel = def.usesInks ? (
    <section data-inks="">
      <h2 className="mb-3 text-[12px] font-semibold tracking-[0.05em] text-muted uppercase">
        {t('effects.editor.inks')}
      </h2>
      <div className="mb-3 flex gap-3.5">
        {[...inks, spec.params.paper ?? '#ffffff'].map((hex, i) => {
          const paper = i >= inks.length;
          const on = i === slotOn;
          return (
            <button
              key={i}
              type="button"
              aria-pressed={on}
              aria-label={
                paper
                  ? t('effects.editor.choosePaper')
                  : t('effects.editor.chooseInk', { n: i + 1 })
              }
              data-ink-slot={paper ? 'paper' : String(i)}
              onClick={() => setSlot(i)}
              className={cn(
                'flex cursor-pointer flex-col items-center gap-[7px] rounded-xl text-[11.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                on ? 'text-ink' : 'text-muted hover:text-ink',
              )}
            >
              <span
                className="size-11 rounded-xl"
                style={{
                  background: hex,
                  boxShadow: `inset 0 0 0 1px rgb(0 0 0 / 0.14), 0 0 0 2px var(--surface), 0 0 0 4px ${on ? 'var(--accent)' : 'transparent'}`,
                }}
              />
              <span>
                {paper
                  ? t('effects.editor.paper')
                  : inks.length > 1
                    ? t('effects.editor.inkN', { n: i + 1 })
                    : t('effects.editor.ink')}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mb-2 text-[12px] text-muted">
        {slotOn >= inks.length
          ? t('effects.editor.pickPaper')
          : inks.length > 1
            ? t('effects.editor.pickInkN', { n: slotOn + 1 })
            : t('effects.editor.pickInk')}
      </p>
      <div className="grid grid-cols-7 gap-2">
        {INKS.map((ink) => {
          const name = t(`effects.ink.${ink.id}`);
          const on = typeof slotColor === 'string' && slotColor.toLowerCase() === ink.hex;
          return (
            // The app's tip, not the browser's title= (R-57); drawn inside the modal sheet.
            <Tip key={ink.id} label={name} side="top" container={content}>
              <button
                type="button"
                aria-label={name}
                aria-pressed={on}
                data-ink={ink.id}
                onClick={() => pickInk(ink.hex)}
                className={cn(
                  'h-9 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-accent',
                  on && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
                )}
                style={{ background: ink.hex, boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.16)' }}
              />
            </Tip>
          );
        })}
      </div>
    </section>
  ) : null;

  const heading = (key: string) => (
    <h2 className="mb-2.5 text-[12px] font-semibold tracking-[0.05em] text-muted uppercase">
      {t(key)}
    </h2>
  );

  const progress = (label: string, note?: string) => (
    <>
      <div className="flex justify-between text-[13px]">
        <span>{label}</span>
        {phase.kind === 'rendering' && bakeSize(sourceAsset) && (
          <span className="font-mono text-[12px] text-muted">{bakeSize(sourceAsset)}</span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={t('effects.editor.renderingLabel')}
        className="h-1.5 overflow-hidden rounded-[3px] bg-surface-2"
      >
        <div
          className={cn(
            'h-1.5 rounded-[3px] bg-accent motion-safe:animate-pulse',
            phase.kind === 'rendering' ? 'w-1/2' : 'w-[85%]',
          )}
        />
      </div>
      {note && <span className="text-[12px] text-muted">{note}</span>}
    </>
  );

  const footer = (
    <footer
      data-editor-phase={phase.kind}
      aria-live="polite"
      className={cn(
        'flex shrink-0 flex-col justify-center border-t border-line',
        phone
          ? 'gap-2 px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))]'
          : 'min-h-24 gap-3 px-5 pt-3.5 pb-4',
      )}
    >
      {phase.kind === 'idle' || phase.kind === 'error' ? (
        <>
          {phase.kind === 'error' && (
            <p role="alert" className="text-[12.5px] text-danger" data-editor-error="">
              {phase.message}
            </p>
          )}
          {phone ? (
            <span className="text-center text-[12px] text-muted">
              {t('effects.editor.besideShort', { name })}
            </span>
          ) : (
            <div className="flex flex-col gap-0.5">
              <span className="text-[13px]" data-version-name="">
                {t('effects.editor.newVersion')} <strong className="font-semibold">{name}</strong>
              </span>
              <span className="text-[12px] text-muted">{t('effects.editor.beside')}</span>
            </div>
          )}
          <div className="flex gap-2">
            {!phone && (
              <Button size="lg" className="h-10 rounded-[10px]" onClick={requestClose}>
                {t('cancel')}
              </Button>
            )}
            <Button
              variant="accent"
              size="lg"
              data-editor-save=""
              disabled={!blob || !sourceAsset}
              onClick={() => void save()}
              className={cn(
                'grow font-semibold',
                phone ? 'h-12 rounded-xl text-[15px]' : 'h-10 rounded-[10px]',
              )}
            >
              {t('effects.editor.save')}
            </Button>
          </div>
        </>
      ) : phase.kind === 'rendering' ? (
        progress(t('effects.editor.rendering'), t('effects.editor.uploadingThen'))
      ) : phase.kind === 'uploading' ? (
        progress(t('effects.editor.uploading'))
      ) : (
        <>
          <div className="flex items-start gap-2.5">
            <span className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-ok/15 text-ok">
              <Check className="size-[13px]" strokeWidth={3} aria-hidden />
            </span>
            <div className="flex flex-col gap-0.5">
              <span className="text-[13px]">
                {t('effects.editor.saved')} <strong className="font-semibold">{phase.name}</strong>
              </span>
              <span className="text-[12px] text-muted">
                {phase.kind === 'saved'
                  ? t('effects.editor.savedBody')
                  : t('effects.editor.pending')}
              </span>
            </div>
          </div>
          <div className="flex gap-2">
            {phase.kind === 'saved' && (
              <Button
                size="lg"
                className="h-10 rounded-[10px]"
                onClick={() => undo(phase.previous)}
              >
                {t('effects.editor.undo')}
              </Button>
            )}
            <Button
              variant="soft"
              size="lg"
              className="h-10 grow rounded-[10px]"
              onClick={() => setPhase({ kind: 'idle' })}
            >
              {t('effects.editor.again')}
            </Button>
            <Button
              variant="accent"
              size="lg"
              className="h-10 rounded-[10px] px-[18px] font-semibold"
              onClick={onClose}
              autoFocus
            >
              {t('effects.editor.done')}
            </Button>
          </div>
        </>
      )}
    </footer>
  );

  const closeButton = (
    <button
      type="button"
      aria-label={t('close')}
      onClick={requestClose}
      disabled={busy}
      className={cn(
        'grid place-items-center rounded-[10px] text-muted hover:bg-ink/6 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45',
        phone ? 'size-11' : 'size-10',
      )}
    >
      <X className="size-[18px]" aria-hidden />
    </button>
  );

  const title = (item.title as string) || '';
  const controls = phone && !more ? def.controls.slice(0, 2) : def.controls;

  return (
    <D.Root open onOpenChange={(open) => !open && requestClose()}>
      <D.Portal>
        <D.Overlay className="fade-in fixed inset-0 z-50 bg-(--scrim) backdrop-blur-[6px]" />
        <D.Content
          ref={setContent}
          data-effects-editor={phone ? 'phone' : 'desktop'}
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (busy || dirty) e.preventDefault();
            if (!busy && dirty) requestClose();
          }}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className={cn(
            'dialog-in fixed z-50 flex flex-col overflow-hidden bg-surface text-ink outline-none',
            phone
              ? 'inset-0'
              : 'top-1/2 left-1/2 h-[min(844px,calc(100dvh-56px))] w-[min(1360px,calc(100vw-80px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl shadow-(--panel-shadow)',
          )}
        >
          <header
            className={cn(
              'flex shrink-0 items-center border-b border-line',
              phone ? 'h-14 justify-between px-2' : 'h-[60px] gap-3.5 pr-4 pl-2.5',
            )}
          >
            {closeButton}
            {phone ? (
              <D.Title className="text-[16px] font-semibold">{t('effects.editor.title')}</D.Title>
            ) : (
              <div className="flex min-w-0 items-baseline gap-2.5">
                <D.Title className="text-[16px] font-semibold">{t('effects.editor.title')}</D.Title>
                {title && <span className="truncate text-[14px] text-muted">{title}</span>}
              </div>
            )}
            {!phone && <div className="grow" />}
            {!phone && sourceSwitch}
            {holdButton}
          </header>
          {phone ? (
            <>
              <div className="flex justify-center bg-surface-2 px-4 pt-4 pb-3">{previewBox}</div>
              <div className="flex min-h-0 grow flex-col gap-[18px] overflow-y-auto px-4 pt-3.5 pb-4">
                {sourceSwitch}
                {tiles}
                {presets}
                <div className="flex flex-col gap-3.5">
                  {controls.map(control)}
                  <button
                    type="button"
                    aria-expanded={more}
                    onClick={() => setMore((m) => !m)}
                    data-more-settings=""
                    className="h-9 self-start px-0.5 text-[13px] text-muted underline underline-offset-[3px] hover:text-ink"
                  >
                    {more ? t('effects.editor.fewer') : t('effects.editor.more')}
                  </button>
                </div>
                {more && inkPanel}
              </div>
            </>
          ) : (
            <div className="flex min-h-0 grow">
              <div className="flex min-w-0 grow flex-col items-center justify-center gap-[18px] bg-surface-2 p-6">
                <div className="grid min-h-0 w-full grow place-items-center">{previewBox}</div>
                <div className="flex w-[440px] max-w-full items-center gap-3">
                  <span className="text-[13px] whitespace-nowrap text-muted" aria-hidden>
                    {t('effects.editor.compare')}
                  </span>
                  <Slider
                    thumbLabel={t('effects.editor.compare')}
                    valueText={t('effects.unit.pct', { value: shownSplit })}
                    min={0}
                    max={100}
                    step={1}
                    value={[shownSplit]}
                    disabled={hold}
                    onValueChange={([v]) => setSplit(v)}
                  />
                  <span className="w-10 text-right font-mono text-[12px] text-muted">
                    {t('effects.unit.pct', { value: shownSplit })}
                  </span>
                </div>
              </div>
              <aside
                aria-label={t('effects.editor.label')}
                className="flex min-h-0 w-[400px] shrink-0 flex-col border-l border-line"
              >
                <div className="flex min-h-0 grow flex-col gap-[22px] overflow-y-auto px-5 pt-[18px] pb-6">
                  <section>
                    {heading('effects.editor.effect')}
                    {tiles}
                  </section>
                  <section>
                    {heading('effects.editor.preset')}
                    {presets}
                  </section>
                  <section>
                    {heading('effects.editor.adjust')}
                    <div className="flex flex-col gap-4">{controls.map(control)}</div>
                  </section>
                  {inkPanel}
                </div>
                {footer}
              </aside>
            </div>
          )}
          {phone && footer}
          <ConfirmDialog request={confirm} onDone={() => setConfirm(null)} />
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** The size a bake makes: the source at most BAKE_SIDE on its long side ("2048 × 1365"). */
function bakeSize(asset: Row | null): string | null {
  const w = Number(asset?.width);
  const h = Number(asset?.height);
  if (!(w > 0 && h > 0)) return null;
  const k = Math.min(1, BAKE_SIDE / Math.max(w, h));
  return t('versions.size', { width: Math.round(w * k), height: Math.round(h * k) });
}

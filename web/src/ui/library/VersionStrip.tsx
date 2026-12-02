// The version strip under the item panel's picture (WP-10.63, ADR-0021 §3; the approved mockup,
// Design artifact "Image Effects Editor", Versions artboard): the item's Original, its Cut-out and
// each effect, newest first, as small labelled tiles, the one the card shows marked "On card".
// Clicking a tile previews it in the picture above (the pane owns that state); "Show this on the
// card" makes the previewed one the shown version everywhere (items.shown_asset_id). The "…" menu
// names the previewed version and offers Download PNG and, for an effect, Remake from these
// settings and Delete version (asked first). "New effect" and Remake open the effects editor
// (effects_editor.ts, EffectsEditor.tsx; WP-10.64), Remake on the version's own edit_params.
import type { Row } from '@saver/extension/sync/merge';
import { Check, Download, Ellipsis, PanelTop, PenLine, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { deleteVersion, setShownAsset } from '@/data/versions';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import { headerable, useHeaderTarget } from '@/ui/page/headerTarget';
import { ConfirmDialog, type ConfirmRequest } from './ConfirmDialog';
import { effectsEditor } from './effects_editor';
import { formatDateTime } from './format';
import { AssetImage } from './media';
import { act } from './organize/errors';
import { downloadPng } from './organize/download';
import { showWrites, type Version } from './versions';

/** A version's one-line facts: its size, and when a made version was made. */
function meta(v: Version): string {
  const w = Number(v.asset.width);
  const h = Number(v.asset.height);
  const size = w > 0 && h > 0 ? t('versions.size', { width: w, height: h }) : null;
  const made =
    v.kind === 'original' || !v.asset.created_at
      ? null
      : t('versions.made', { when: formatDateTime(Date.parse(String(v.asset.created_at))) });
  return [size, made].filter(Boolean).join(' · ');
}

export function VersionStrip({
  item,
  details,
  versions,
  viewing,
  shownId,
  onView,
}: {
  item: Row;
  details: Row | undefined;
  versions: Version[];
  /** The id of the version previewed in the picture. */
  viewing: string;
  /** The id of the version the card shows, or null. */
  shownId: string | null;
  onView(id: string): void;
}) {
  const { account, cache, notify, sync } = useApp();
  // WP-10.65: "Use as page header" when the panel is open over a collection page.
  const headerTarget = useHeaderTarget();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const hintId = useId();
  const current = versions.find((v) => v.id === viewing) ?? versions[0];
  if (!current) return null;
  const push = () => void sync.sync().catch(() => undefined);
  const show = (v: Version) =>
    void act(notify, async () => {
      const w = showWrites(v, details);
      await setShownAsset(account, String(item.id), w.items.shown_asset_id);
      if (w.polish) {
        await account.write('product_details', String(item.id), { polish_params: w.polish });
      }
      push();
    });
  const remove = (v: Version) =>
    void act(notify, async () => {
      const ok = await new Promise<boolean>((resolve) =>
        setConfirm({
          title: t('versions.deleteTitle', { name: v.label }),
          body: t('versions.deleteBody'),
          action: t('versions.delete'),
          danger: true,
          resolve,
        }),
      );
      if (!ok) return;
      await deleteVersion(account, item, v.asset);
      onView(versions[0].id);
      push();
    });
  const download = (v: Version) =>
    void downloadPng(
      cache,
      v.asset,
      `${(item.title as string) || t('versions.file')} - ${v.label}`,
    ).catch(() => notify(t('media.downloadFailed'), 'error'));
  const canShow = current.id !== shownId && current.showable;

  return (
    <section
      data-versions=""
      aria-label={t('versions.title')}
      className="flex shrink-0 flex-col gap-2.5 px-5 pb-4 md:px-7 md:pb-5"
    >
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 className="text-[12px] font-semibold tracking-[0.05em] text-muted uppercase">
          {t('versions.title')}
        </h2>
        <div className="flex items-center gap-2">
          {canShow && (
            <Button variant="accent" className="h-9 px-3.5" onClick={() => show(current)}>
              {t('versions.show')}
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <Button size="icon" className="size-9" aria-label={t('versions.more')}>
                <Ellipsis aria-hidden />
              </Button>
            </MenuTrigger>
            <MenuContent side="top" align="end" className="w-[260px]" data-version-menu="">
              <div className="mb-1 border-b border-line px-2.5 pt-1.5 pb-2.5">
                <div className="text-[13px] font-semibold">{current.label}</div>
                <div className="mt-0.5 text-[12px] text-muted">{meta(current)}</div>
              </div>
              {current.kind === 'effect' && (
                <MenuItem
                  icon={<PenLine />}
                  disabled={!effectsEditor.available || !current.remakeable}
                  onSelect={() => effectsEditor.open(item, current.asset)}
                >
                  {t('versions.remake')}
                </MenuItem>
              )}
              <MenuItem icon={<Download />} onSelect={() => download(current)}>
                {t('versions.downloadPng')}
              </MenuItem>
              {headerTarget && (
                <MenuItem
                  icon={<PanelTop />}
                  disabled={!headerable(current.asset)}
                  aria-labelledby={`${hintId}-name`}
                  aria-describedby={hintId}
                  onSelect={() => void headerTarget.use(item, current.asset)}
                  data-use-as-header=""
                  className="items-start [&>span:first-child]:mt-px"
                >
                  {/* The hint is shown, not a browser title= (R-57, vitest:no_native_titles). */}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span id={`${hintId}-name`}>{t('versions.useAsHeader')}</span>
                    <span id={hintId} className="text-[11.5px] leading-[1.35] text-muted">
                      {t('versions.useAsHeaderHint', { name: headerTarget.name })}
                    </span>
                  </span>
                </MenuItem>
              )}
              {current.deletable && (
                <MenuItem danger icon={<Trash2 />} onSelect={() => remove(current)}>
                  {t('versions.delete')}
                </MenuItem>
              )}
              {current.kind === 'original' && (
                <p className="px-2.5 pt-1 pb-1.5 text-[12px] text-muted">
                  {t('versions.originalKept')}
                </p>
              )}
            </MenuContent>
          </Menu>
        </div>
      </div>
      <div className="-mx-1 flex items-start gap-3 overflow-x-auto px-1 pt-1 pb-1">
        {versions.map((v) => {
          const pressed = v.id === current.id;
          const onCard = v.id === shownId;
          return (
            <button
              key={v.id}
              type="button"
              aria-pressed={pressed}
              data-version={v.kind}
              data-version-id={v.id}
              data-on-card={onCard || undefined}
              onClick={() => onView(v.id)}
              className={cn(
                'flex w-[112px] shrink-0 cursor-pointer flex-col gap-1.5 text-left outline-none',
                pressed ? 'text-ink' : 'text-muted hover:text-ink',
              )}
            >
              <span
                className={cn(
                  'relative block h-20 w-full overflow-hidden rounded-[9px] transition-shadow duration-(--dur-fast)',
                  v.kind === 'cutout' ? 'catalog-plate' : 'bg-surface',
                  pressed ? 'ring-2 ring-accent' : 'ring-1 ring-line/70',
                )}
              >
                <AssetImage
                  asset={v.asset}
                  fit={v.kind === 'cutout' ? 'contain' : 'cover'}
                  tint="transparent"
                  alt=""
                  className="size-full"
                />
                {onCard && (
                  <span className="absolute bottom-1.5 left-1.5 inline-flex h-[18px] items-center rounded-[5px] bg-accent px-1.5 text-[10.5px] font-semibold text-accent-ink">
                    {t('versions.onCard')}
                  </span>
                )}
              </span>
              <span className="truncate text-[12px] leading-[1.3] font-medium">{v.label}</span>
            </button>
          );
        })}
        <Tip
          label={effectsEditor.available ? t('versions.newEffect') : t('versions.newEffectSoon')}
        >
          {/* A disabled button gets no pointer events: the tip sits on its wrapper. */}
          <span tabIndex={effectsEditor.available ? -1 : 0} className="shrink-0">
            <button
              type="button"
              disabled={!effectsEditor.available}
              onClick={() => effectsEditor.open(item)}
              data-version-new=""
              className="flex h-20 w-[112px] flex-col items-center justify-center gap-1.5 rounded-[9px] border-[1.5px] border-dashed border-line text-[12.5px] text-muted enabled:cursor-pointer enabled:hover:text-ink disabled:opacity-60"
            >
              <Plus className="size-[18px]" aria-hidden />
              {t('versions.newEffect')}
            </button>
          </span>
        </Tip>
      </div>
      <ConfirmDialog request={confirm} onDone={() => setConfirm(null)} />
    </section>
  );
}

/** The pill over the picture when the previewed version is the one the card shows. */
export function OnCardPill() {
  return (
    <span
      data-on-card-pill=""
      className="pointer-events-none absolute top-3.5 left-1/2 inline-flex h-[30px] -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-3 text-[12.5px] text-white md:top-4"
    >
      <Check className="size-[13px]" strokeWidth={3} aria-hidden />
      {t('versions.showing')}
    </span>
  );
}

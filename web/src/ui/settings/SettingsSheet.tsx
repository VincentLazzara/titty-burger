// Settings (WP-10.7, WP-10.29): appearance (synced across the user's browsers, R-52), the default
// view and card size, keeping the library on this computer, the image cache, product cut-outs
// (WP-10.18), auction notifications (C14), and a preferences file to move all of it to another
// browser. One segmented control throughout, swatches with a selected ring ("Default" is one),
// the card size with its value over the thumb (audit #51); a theme or palette change cross-fades.
import { Check, Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import {
  ACCENTS,
  CARD_STYLES,
  FONTS,
  PRESETS,
  THEMES,
  exportPrefs,
  parseImport,
  ImportError,
} from '@/prefs/prefs';
import { resolvedTheme } from '@/prefs/theme';
import { AlertSettings } from '@/ui/alerts/AlertSettings';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Switch } from '@/ui/kit/controls';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { Segmented } from '@/ui/kit/segmented';
import { withThemeTransition } from '@/ui/kit/transition';
import { formatBytes } from '@/ui/library/format';
import { useUi } from '@/ui/library/ui-state';
import { AiSettings } from './AiSettings';
import { CutoutSettings } from './CutoutSettings';
import { SettingsSection, SyncedNote } from './SettingsSection';

const PRESET_SWATCH: Record<(typeof PRESETS)[number], [string, string, string]> = {
  lighttable: ['#f0f1f3', '#ffffff', '#ec5b2a'],
  // (The standard palette in dark: its swatch follows the theme.)
  paper: ['#f6f5f1', '#fffefb', '#ec5b2a'],
  darkroom: ['#120f0d', '#1c1714', '#e9572b'],
  studio: ['#262a31', '#30353d', '#ec5b2a'],
};
const CAPS = [250, 500, 1000, 2000];

const STANDARD_DARK: [string, string, string] = ['#141517', '#1d1f22', '#f2683a'];

function Field({
  label,
  hint,
  synced,
  children,
}: {
  /** None when the section's heading already names it. */
  label?: string;
  hint?: string;
  /** Synced across the user's browsers (R-52): said beside the label. */
  synced?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="py-3">
      {(label || synced) && (
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <span className="text-[13px] font-medium">{label}</span>
          {synced && <SyncedNote />}
        </div>
      )}
      {children}
      {hint && <p className="mt-1.5 text-[12px] text-muted">{hint}</p>}
    </div>
  );
}

/** An accent swatch: a ring and a check when chosen; its name in a tooltip. */
function Swatch({
  color,
  label,
  on,
  onPick,
}: {
  color: string;
  label: string;
  on: boolean;
  onPick(): void;
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={label}
        onClick={onPick}
        className={cn(
          'grid size-7 place-items-center rounded-full ring-offset-2 ring-offset-surface transition-[box-shadow,transform] duration-(--dur-fast) ease-(--ease-out) hover:scale-105 active:scale-95 motion-reduce:hover:scale-100 motion-reduce:active:scale-100',
          on ? 'ring-2 ring-ink' : 'ring-0 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]',
        )}
        style={{ background: color }}
      >
        {on && <Check className="size-3.5 text-white drop-shadow-[0_1px_1px_rgb(0_0_0/0.35)]" />}
      </button>
    </Tip>
  );
}

export function SettingsSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const { prefs, setPrefs, cache, local, notify, account } = useApp();
  const ui = useUi();
  const [usage, setUsage] = useState<number | null>(null);
  const [persistNote, setPersistNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) void cache.usage().then(setUsage);
  }, [open, cache]);

  const dark =
    resolvedTheme(prefs, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false) ===
    'dark';
  // Theme and palette cross-fade where the browser can (audit #56).
  const setLook = (patch: Partial<typeof prefs>) =>
    withThemeTransition(() => setPrefs((p) => ({ ...p, ...patch })));

  const keepOffline = async (on: boolean) => {
    if (!on) {
      setPrefs((p) => ({ ...p, keepOffline: false }));
      setPersistNote(t('settings.keepOff'));
      return;
    }
    // Asked only now, when the user picks the feature (agent brief: permissions).
    const granted = (await navigator.storage?.persist?.().catch(() => false)) ?? false;
    setPrefs((p) => ({ ...p, keepOffline: granted }));
    setPersistNote(granted ? t('settings.keepGranted') : t('settings.keepDenied'));
  };

  const doExport = async () => {
    const searches = await local.searches.toArray();
    const blob = new Blob([exportPrefs(prefs, searches)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'saver-web-preferences.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const doImport = async (f: File) => {
    try {
      const { prefs: next, searches } = parseImport(await f.text());
      const ok = await ui.confirm({
        title: t('settings.importTitle'),
        body: t('settings.importBody', { count: searches.length }),
        action: t('settings.importAction'),
      });
      if (!ok) return;
      setPrefs(() => next);
      await local.searches.bulkPut(searches);
      notify(t('settings.imported'));
    } catch (e) {
      notify(
        e instanceof ImportError
          ? t(`settings.importError.${e.message}`)
          : t('settings.importError.not_json'),
        'error',
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent side="right" title={t('settings.title')} description={t('settings.lead')}>
        <div className="divide-y divide-line">
          {/* Every section has the same heading (the design review, SR 33); the fields under it
              keep the smaller label. Appearance syncs as a whole, so it says so once. */}
          <SettingsSection title={t('settings.theme')} synced data-settings="appearance">
            <Field label={t('settings.mode')}>
              <Segmented
                value={prefs.theme}
                onChange={(theme) => setLook({ theme })}
                label={t('settings.mode')}
                options={THEMES.map((v) => ({ value: v, label: t(`settings.theme.${v}`) }))}
              />
            </Field>
            <Field
              label={t('settings.preset')}
              hint={
                prefs.preset === 'darkroom' || prefs.preset === 'studio'
                  ? t('settings.presetDark')
                  : undefined
              }
            >
              <div className="grid grid-cols-2 gap-2">
                {PRESETS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={prefs.preset === v}
                    onClick={() => setLook({ preset: v })}
                    className={cn(
                      pressable,
                      'flex items-center gap-2 rounded-xl border p-2 text-left text-[13px]',
                      prefs.preset === v
                        ? 'border-ink shadow-[0_0_0_1px_var(--ink)]'
                        : 'border-line hover:border-ink/40',
                    )}
                  >
                    <span
                      className="flex h-8 w-12 overflow-hidden rounded-md border border-line"
                      aria-hidden
                    >
                      {(v === 'lighttable' && dark ? STANDARD_DARK : PRESET_SWATCH[v]).map((c) => (
                        <span key={c} className="flex-1" style={{ background: c }} />
                      ))}
                    </span>
                    {t(`settings.preset.${v}`)}
                  </button>
                ))}
              </div>
            </Field>
            <Field label={t('settings.accent')}>
              <div
                className="flex flex-wrap items-center gap-2.5"
                role="group"
                aria-label={t('settings.accent')}
              >
                <Swatch
                  color="var(--mark)"
                  label={t('settings.accentDefault')}
                  on={!prefs.accent}
                  onPick={() => setPrefs((p) => ({ ...p, accent: null }))}
                />
                {ACCENTS.map((c) => (
                  <Swatch
                    key={c}
                    color={c}
                    label={c}
                    on={prefs.accent === c}
                    onPick={() => setPrefs((p) => ({ ...p, accent: c }))}
                  />
                ))}
              </div>
            </Field>
            <Field label={t('settings.font')}>
              <Segmented
                value={prefs.font}
                onChange={(font) => setPrefs((p) => ({ ...p, font }))}
                label={t('settings.font')}
                options={FONTS.map((v) => ({ value: v, label: t(`settings.font.${v}`) }))}
              />
            </Field>
            <Field label={t('settings.cards')}>
              <Segmented
                value={prefs.cards}
                onChange={(cards) => setPrefs((p) => ({ ...p, cards }))}
                label={t('settings.cards')}
                options={CARD_STYLES.map((v) => ({ value: v, label: t(`settings.cards.${v}`) }))}
              />
            </Field>
          </SettingsSection>
          <SettingsSection title={t('settings.section.browser')} data-settings="browser">
            <Field label={t('settings.keep')} hint={persistNote ?? t('settings.keepHint')}>
              <label className="flex items-center gap-2 text-[13px]">
                <Switch
                  checked={prefs.keepOffline}
                  onCheckedChange={(on) => void keepOffline(on)}
                />
                {prefs.keepOffline ? t('settings.keepOn') : t('settings.keepOffLabel')}
              </label>
            </Field>
            <Field
              label={t('settings.cache')}
              hint={
                usage !== null ? t('settings.cacheUsage', { used: formatBytes(usage) }) : undefined
              }
            >
              <Segmented
                value={String(prefs.cacheCapMb)}
                onChange={(mb) => setPrefs((p) => ({ ...p, cacheCapMb: Number(mb) }))}
                label={t('settings.cache')}
                options={CAPS.map((mb) => ({
                  value: String(mb),
                  label: formatBytes(mb * 1_000_000),
                }))}
              />
            </Field>
            <Field label={t('settings.deviceName')} hint={t('settings.deviceHint')}>
              <p className="text-[13px]">{account.env.deviceName}</p>
            </Field>
          </SettingsSection>
          <AiSettings />
          <CutoutSettings />
          <AlertSettings />
          <SettingsSection title={t('settings.file')} data-settings="file">
            <Field hint={t('settings.fileHint')}>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void doExport()}>
                  <Download />
                  {t('settings.export')}
                </Button>
                <Button size="sm" onClick={() => file.current?.click()}>
                  <Upload />
                  {t('settings.import')}
                </Button>
                <input
                  ref={file}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  aria-label={t('settings.import')}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void doImport(f);
                  }}
                />
              </div>
            </Field>
          </SettingsSection>
          <div className="pt-4">
            <Button variant="secondary" onClick={() => (onOpenChange(false), ui.openSignOut())}>
              {t('account.signOut')}
            </Button>
            <p className="mt-3 text-[11.5px] text-muted">
              {t('settings.version', { version: __APP_VERSION__ })}
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

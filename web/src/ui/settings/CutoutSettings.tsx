// Product cut-outs in Settings (WP-10.18, ADR-0014 §4; WP-10.63, ADR-0021 §2): one switch, on by
// default, and while it is on what the queue is doing ("Cutting out 3 of 80"). Nothing asks before
// cut-outs run and Settings says nothing more (the user, 2026-12-01: "why would it NOT be on? Why
// would I care about that text?"; 21-decisions-and-risks.md, C-20). The setting is this
// browser's; it never syncs.
import { useCutouts, useCutoutStatus } from '@/data/cutouts';
import { t } from '@/messages/t';
import { SettingsSection } from './SettingsSection';
import { Switch } from '@/ui/kit/controls';
import { cutoutLine } from './CutoutStatus';

export function CutoutSettings() {
  const cutouts = useCutouts();
  const status = useCutoutStatus();
  if (!cutouts) return null;
  const { settings, setSettings } = cutouts;
  const line = cutoutLine(status);
  return (
    <SettingsSection title={t('cutouts.title')} data-testid="cutout-settings">
      <div className="pt-1 pb-3">
        <label className="flex items-center gap-2 text-[13px]">
          <Switch
            checked={settings.enabled}
            onCheckedChange={(on) => setSettings(() => ({ enabled: on }))}
            aria-label={t('cutouts.on')}
          />
          {t('cutouts.on')}
        </label>
        {settings.enabled && line && <p className="mt-2 text-[12px] text-muted">{line}</p>}
      </div>
    </SettingsSection>
  );
}

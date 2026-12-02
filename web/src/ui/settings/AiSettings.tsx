// "AI and automation" in Settings (WP-10.52; the user, 2026-11-13: "add settings panel in app to turn any of these
// off at any time"). One switch per feature that exists, synced (user_settings.ai_features, 0038): the server stops
// the work and the library hides what it wrote. Turning one back on applies to what is saved from then on.
// The design review (SR 33): two sections, "AI" (the switches that use the assistant budget) and "Automatic" (Cards
// by kind and Reader view, which are not AI); each switch says what it does in one line, with More for the rest.
import { useId, useState } from 'react';
import { aiFeaturePatch, type AiFeature } from '@/core/ai_features';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Switch } from '@/ui/kit/controls';
import { pressable } from '@/ui/kit/pressable';
import { SettingsSection } from './SettingsSection';

/** The switches that call the assistant (its monthly budget), in order. */
export const AI_ASSISTANT: readonly AiFeature[] = [
  'names',
  'note_tags',
  'note_tidy',
  'collection_suggest',
  'smart_spaces',
];
/** The switches that work without the assistant. */
export const AI_AUTOMATIC: readonly AiFeature[] = ['kind', 'reader'];
/** The switches shown, in order; later features join as they ship. */
export const AI_SWITCHES: readonly AiFeature[] = [...AI_ASSISTANT, ...AI_AUTOMATIC];

export function AiSettings() {
  const { account, library, notify } = useApp();
  const [busy, setBusy] = useState<AiFeature | null>(null);
  const flip = async (key: AiFeature, on: boolean) => {
    setBusy(key);
    try {
      await account.write('user_settings', account.userId, {
        ai_features: aiFeaturePatch(key, on),
      });
    } catch (e) {
      notify(
        t('settings.ai.failed', { reason: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setBusy(null);
    }
  };
  const list = (keys: readonly AiFeature[]) => (
    <ul className="m-0 mt-1 list-none p-0">
      {keys.map((key) => (
        <AiSwitch
          key={key}
          feature={key}
          on={library.ai[key]}
          busy={busy === key}
          onChange={(on) => void flip(key, on)}
        />
      ))}
    </ul>
  );
  return (
    <div className="divide-y divide-line" data-ai-settings="">
      <SettingsSection
        title={t('settings.ai.groupAi')}
        aside={t('settings.ai.budget')}
        synced
        lead={<More short={t('settings.ai.lead')} more={t('settings.ai.hint')} />}
        data-ai-group="assistant"
      >
        {list(AI_ASSISTANT)}
      </SettingsSection>
      <SettingsSection
        title={t('settings.ai.groupAuto')}
        synced
        lead={t('settings.ai.autoLead')}
        data-ai-group="automatic"
      >
        {list(AI_AUTOMATIC)}
      </SettingsSection>
    </div>
  );
}

/** One switch: its name, what it does in one line, More for the rest. */
function AiSwitch({
  feature,
  on,
  busy,
  onChange,
}: {
  feature: AiFeature;
  on: boolean;
  busy: boolean;
  onChange(on: boolean): void;
}) {
  const id = useId();
  return (
    <li className="flex items-start gap-3 py-2" data-ai-row={feature}>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block cursor-pointer text-[13px]">
          {t(`settings.ai.${feature}`)}
        </label>
        <div className="text-[11.5px] leading-4 text-muted">
          <More short={t(`settings.ai.${feature}Short`)} more={t(`settings.ai.${feature}Hint`)} />
        </div>
      </div>
      <Switch
        id={id}
        className="mt-0.5"
        checked={on}
        disabled={busy}
        onCheckedChange={onChange}
        aria-label={t(`settings.ai.${feature}`)}
        data-ai-switch={feature}
      />
    </li>
  );
}

/** One line, and a "More" that shows the whole text in its place (and "Less" to fold it). */
function More({ short, more }: { short: string; more: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    // Folded: one line that truncates, More after it. Open: the whole text, Less at its end.
    <span className={open ? 'block' : 'flex min-w-0 items-baseline gap-1.5'}>
      <span id={id} className={open ? undefined : 'min-w-0 truncate'} data-more-text="">
        {open ? more : short}
      </span>
      {open && ' '}
      <button
        type="button"
        className={cn(
          pressable,
          'shrink-0 rounded-sm text-[11.5px] font-medium text-ink underline-offset-2 hover:underline',
        )}
        aria-expanded={open}
        aria-controls={id}
        data-more=""
        onClick={() => setOpen((o) => !o)}
      >
        {open ? t('settings.ai.less') : t('settings.ai.more')}
      </button>
    </span>
  );
}

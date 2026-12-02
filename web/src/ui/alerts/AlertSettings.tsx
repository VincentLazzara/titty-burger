// "Notify me when lots are ending" (WP-10.26, R-41, audit #53, contract C14), mounted in Settings by
// WP-10.29. Switching it on asks this browser for notification permission, from the click, and says
// why first; a denial says what did not happen and how to retry. With permission, the browser
// subscribes to Web Push (when the build has a VAPID key and a service worker runs), so alerts also
// arrive when no Saver tab is open; otherwise the open tab alerts on its own. The scope narrows
// alerts to the Priority list. These settings stay in this browser; the web device keeps
// `devices.notifications = 'unknown'` and never writes reminders rows.
import { useState } from 'react';
import { t } from '@/messages/t';
import { Segmented } from '@/ui/kit/segmented';
import { useApp } from '@/ui/app/context';
import { Switch } from '@/ui/kit/controls';
import { SettingsSection } from '@/ui/settings/SettingsSection';
import { DEFAULT_ALERT_PREFS, useAlertPrefs, writeAlertPrefs } from './prefs';
import { disablePush, enablePush, pushSupported, type RpcClient } from './push';
import type { AlertScope } from './schedule';

type Permission = NotificationPermission | 'unsupported';

function permissionNow(): Permission {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

export function AlertSettings() {
  const { local, session } = useApp();
  const client = session.install.auth.client as unknown as RpcClient;
  const stored = useAlertPrefs(local);
  const prefs = stored ?? DEFAULT_ALERT_PREFS;
  const [permission, setPermission] = useState<Permission>(permissionNow);
  const [busy, setBusy] = useState(false);
  const [pushFailed, setPushFailed] = useState(false);
  const unsupported = permission === 'unsupported';

  const turnOn = async () => {
    // Asked from the click itself, before anything else waits.
    const asked =
      permissionNow() === 'default'
        ? Notification.requestPermission()
        : Promise.resolve(permissionNow());
    setBusy(true);
    try {
      const answer = await asked;
      setPermission(answer);
      if (answer !== 'granted') {
        await writeAlertPrefs(local, { notify: false, push: false });
        return;
      }
      let push = false;
      if (pushSupported()) {
        push = await enablePush(client, prefs.scope).catch(() => false);
        setPushFailed(!push);
      }
      await writeAlertPrefs(local, { notify: true, push });
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      if (prefs.push) await disablePush(client).catch(() => undefined);
      await writeAlertPrefs(local, { notify: false, push: false });
      setPushFailed(false);
    } finally {
      setBusy(false);
    }
  };

  const setScope = async (scope: AlertScope) => {
    const next = await writeAlertPrefs(local, { scope });
    if (next.notify && next.push) await enablePush(client, scope).catch(() => false);
  };

  return (
    <SettingsSection title={t('alerts.settings.title')} data-alert-settings="">
      <div className="pt-1 pb-3">
        <label className="flex items-center gap-2 text-[13px]">
          <Switch
            checked={prefs.notify}
            disabled={busy || unsupported || stored === null}
            onCheckedChange={(on) => void (on ? turnOn() : turnOff())}
            aria-label={t('alerts.settings.switch')}
          />
          {t('alerts.settings.switch')}
        </label>
        <p className="mt-1.5 text-[12px] text-muted">{t('alerts.settings.why')}</p>
        {unsupported && (
          <p className="mt-2 text-[12px] text-danger">{t('alerts.settings.unsupported')}</p>
        )}
        {permission === 'denied' && (
          <p role="alert" className="mt-2 text-[12px] text-danger">
            {t('alerts.settings.denied')}
          </p>
        )}
        {prefs.notify && (
          <p className="mt-2 text-[12px] text-muted">
            {prefs.push
              ? t('alerts.settings.pushOn')
              : pushFailed
                ? t('alerts.settings.pushFailed')
                : t('alerts.settings.pushOff')}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-[12.5px] text-muted">{t('alerts.settings.scope')}</span>
          <Segmented
            size="sm"
            label={t('alerts.settings.scope')}
            value={prefs.scope}
            onChange={(scope) => void setScope(scope)}
            options={[
              { value: 'all', label: t('alerts.settings.scopeAll') },
              { value: 'priority', label: t('alerts.settings.scopePriority') },
            ]}
          />
        </div>
      </div>
    </SettingsSection>
  );
}

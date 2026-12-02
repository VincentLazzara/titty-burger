// A section of Settings (the design review, SR 33): one heading style for every section, so
// Appearance, AI, Automatic, Product cut-outs and Notifications read as peers, with the fields
// under them in the smaller label style. "Synced across your browsers" is said once, beside the
// heading of a section whose settings all sync (R-52).
import { Cloud } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { t } from '@/messages/t';

export function SyncedNote() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-muted"
      data-synced=""
    >
      <Cloud className="size-3" aria-hidden />
      {t('prefsSync.synced')}
    </span>
  );
}

export function SettingsSection({
  title,
  aside,
  synced,
  lead,
  children,
  ...data
}: {
  title: string;
  /** A muted word after the title ("Uses the assistant budget"). */
  aside?: string;
  synced?: boolean;
  /** One line under the heading. */
  lead?: ReactNode;
  children: ReactNode;
} & Record<`data-${string}`, string>) {
  const id = useId();
  return (
    <section className="pt-5 pb-2" aria-labelledby={id} data-settings-section="" {...data}>
      <div className="flex items-baseline justify-between gap-3">
        <h3
          id={id}
          className="font-display m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-[18px] leading-tight font-normal tracking-[-0.01em] text-ink"
        >
          {title}
          {aside && (
            <span className="font-sans text-[11.5px] tracking-normal text-muted">{aside}</span>
          )}
        </h3>
        {synced && <SyncedNote />}
      </div>
      {lead && <div className="mt-1 text-[12px] text-muted">{lead}</div>}
      {children}
    </section>
  );
}

// When the library last synced, in words, so stale values never look fresh (spec "Make the status
// understandable"). Offline, an expired sign-in or a stop say what happens and what to do. The
// account menu keeps 8 px off the window's edges, opens from the avatar, shortens a long email,
// and offers "Install Saver as an app" where the browser can (audit #6, C15).
import {
  Bug,
  CircleAlert,
  CloudOff,
  LoaderCircle,
  LogOut,
  RefreshCw,
  Settings,
  UserRound,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAccountState } from '@/data/library';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { InstallItem } from '@/ui/app/InstallItem';
import { Button } from '@/ui/kit/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/ui/kit/menu';
import { Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { openReport, reportKeys } from '@/ui/report/ReportProblem';
import { relative } from './format';
import { useUi } from './ui-state';

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function SyncStatus({ compact = false }: { compact?: boolean }) {
  const { account, sync, online, session } = useApp();
  const ui = useUi();
  const state = useAccountState(account);
  const now = useNow();
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    session.install.auth.current().then(
      (s) => setEmail(s?.email ?? null),
      () => undefined,
    );
  }, [session]);
  if (!state) return null;
  const syncing = sync.busy;
  const last = state.lastSyncAt ? Date.parse(state.lastSyncAt) : null;
  const first = state.cursor === null || state.snapshot !== null;

  let icon = <RefreshCw className="size-3.5" aria-hidden />;
  let line: string;
  let tone: 'muted' | 'warn' = 'muted';
  if (state.stopped === 'upgrade_required') {
    line = t('sync.upgrade');
    tone = 'warn';
    icon = <CircleAlert className="size-3.5" aria-hidden />;
  } else if (state.session === 'expired') {
    line = t('sync.expired');
    tone = 'warn';
    icon = <CircleAlert className="size-3.5" aria-hidden />;
  } else if (!online) {
    line = last ? t('sync.offlineSince', { when: relative(last, now) }) : t('sync.offline');
    tone = 'warn';
    icon = <CloudOff className="size-3.5" aria-hidden />;
  } else if (syncing && first) {
    line = t('sync.first');
    icon = <LoaderCircle className="size-3.5 animate-spin" aria-hidden />;
  } else if (syncing) {
    line = t('sync.syncing');
    icon = <LoaderCircle className="size-3.5 animate-spin" aria-hidden />;
  } else if (state.lastError && state.lastError !== 'offline') {
    line = last ? t('sync.failedSince', { when: relative(last, now) }) : t('sync.failed');
    tone = 'warn';
    icon = <CircleAlert className="size-3.5" aria-hidden />;
  } else {
    line = last ? t('sync.last', { when: relative(last, now) }) : t('sync.never');
  }

  const accountMenu = (
    <Menu>
      <Tip label={t('account.menu')}>
        <MenuTrigger asChild>
          <Button
            variant="ghost"
            size="iconSm"
            className="rounded-full text-muted hover:text-ink"
            aria-label={t('account.menu')}
          >
            <UserRound />
          </Button>
        </MenuTrigger>
      </Tip>
      <MenuContent
        align="start"
        side={compact ? 'right' : 'top'}
        collisionPadding={8}
        className="max-w-[min(300px,calc(100vw-16px))]"
      >
        {email && (
          <MenuLabel className="truncate" data-account-email="">
            {email}
          </MenuLabel>
        )}
        {state.session === 'expired' && (
          <MenuItem icon={<RefreshCw />} onSelect={() => void session.signInWithGoogle()}>
            {t('account.signInAgain')}
          </MenuItem>
        )}
        <MenuItem icon={<Settings />} onSelect={() => ui.openSettings()}>
          {t('settings.title')}
        </MenuItem>
        <MenuItem icon={<Bug />} shortcut={reportKeys()} onSelect={() => openReport()}>
          {t('report.menu')}
        </MenuItem>
        <InstallItem />
        <MenuSeparator />
        <MenuItem icon={<LogOut />} onSelect={() => ui.openSignOut()}>
          {t('account.signOut')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1">
        {state.attention.length > 0 && (
          <Tip label={t('attention.count', { count: state.attention.length })}>
            <button
              type="button"
              onClick={() => ui.openAttention()}
              aria-label={t('attention.count', { count: state.attention.length })}
              className={cn(
                pressable,
                'grid size-7 place-items-center rounded-full bg-danger/12 text-danger hover:bg-danger/20 active:bg-danger/25',
              )}
            >
              <CircleAlert className="size-3.5" aria-hidden />
            </button>
          </Tip>
        )}
        <Tip label={line}>
          <button
            type="button"
            onClick={() => void sync.sync()}
            aria-label={line}
            className={cn(
              pressable,
              'grid size-7 place-items-center rounded-full hover:bg-ink/6',
              tone === 'warn' ? 'text-danger' : 'text-muted',
            )}
          >
            {icon}
          </button>
        </Tip>
        {accountMenu}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {state.attention.length > 0 && (
        <button
          type="button"
          onClick={() => ui.openAttention()}
          className={cn(
            pressable,
            'flex w-full items-center gap-1.5 rounded-lg bg-danger/10 px-2.5 py-1.5 text-left text-[12px] font-medium text-danger hover:bg-danger/15 active:bg-danger/20',
          )}
        >
          <CircleAlert className="size-3.5" aria-hidden />
          {t('attention.count', { count: state.attention.length })}
        </button>
      )}
      <div className="flex items-center gap-1">
        <Tip label={t('sync.now')}>
          <button
            type="button"
            onClick={() => void sync.sync()}
            className={cn(
              pressable,
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[12px] hover:bg-ink/5',
              tone === 'warn' ? 'text-danger' : 'text-muted',
            )}
          >
            {icon}
            <span className="truncate" aria-live="polite">
              {line}
            </span>
          </button>
        </Tip>
        {accountMenu}
      </div>
    </div>
  );
}

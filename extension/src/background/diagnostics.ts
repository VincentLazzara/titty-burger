// The diagnostics export (docs/dev-plan/10 WP-0.12): the log ring, the sync state and a summary
// of the outbox, the upload queue and failed jobs. It has ids, states, counts and error codes.
// It never has item content: no titles, notes, URLs, image bytes, op payloads or error messages.
import type { Account, SessionState } from '../sync/engine';
import type { Install } from '../sync/install';
import { redactText, type LogEntry, type RingLog } from './log';

export const DIAGNOSTICS_FORMAT = 1;
const MAX_FAILURES = 50;

export interface OutboxGroup {
  entity: string;
  op: string;
  paused: string | null;
  attempts: number;
  count: number;
}

export interface ProcessingFailure {
  entity: string;
  id: string;
  state: string;
}

export interface AccountSummary {
  user_id: string;
  device_id: string;
  session: SessionState;
  stopped: string | null;
  registered: boolean;
  cursor: number | null;
  full_resyncs: number;
  snapshot_unfinished: boolean;
  last_sync_at: string | null;
  last_sync_error: string | null;
  clock_skew_seconds: number | null;
  server_time_skew_seconds: number | null;
  outbox: {
    total: number;
    paused: number;
    oldest_created_at: string | null;
    groups: OutboxGroup[];
  };
  uploads: { queued: number; failing: number };
  assets: Record<string, number>;
  notices: Record<string, number>;
  processing_failures: ProcessingFailure[];
}

export interface Diagnostics {
  format: typeof DIAGNOSTICS_FORMAT;
  exported_at: string;
  app_version: string;
  platform: 'firefox';
  online: boolean;
  account: AccountSummary | null;
  unassigned_outbox: number;
  log: LogEntry[];
}

/** A server or store string that goes in the export: a state, a status or a code. */
function safe(value: unknown): string {
  return redactText(String(value)).slice(0, 60);
}

function count(values: Iterable<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) out[value] = (out[value] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function processingFailures(account: Account): Promise<ProcessingFailure[]> {
  const out: ProcessingFailure[] = [];
  const failed: [string, string, string[]][] = [
    ['reading_content', 'state', ['failed']],
    ['transcripts', 'state', ['failed']],
    ['product_details', 'polish_state', ['failed']],
    ['reminder_deliveries', 'state', ['failed', 'expired']],
  ];
  for (const [entity, column, states] of failed) {
    for (const row of await account.store.rows(entity)) {
      const state = row[column] as string | undefined;
      if (!row.deleted_at && state && states.includes(state)) {
        out.push({ entity, id: safe(row.id), state: safe(state) });
      }
    }
  }
  return out.slice(0, MAX_FAILURES);
}

export async function summarizeAccount(account: Account): Promise<AccountSummary> {
  const store = account.store;
  const ops = await store.outbox();
  const groups = new Map<string, OutboxGroup>();
  for (const op of ops) {
    const group: OutboxGroup = {
      entity: safe(op.entity),
      op: safe(op.op),
      paused: op.paused ? safe(op.paused) : null,
      attempts: op.attempts,
      count: 0,
    };
    const key = JSON.stringify([group.entity, group.op, group.paused, group.attempts]);
    groups.set(key, groups.get(key) ?? group);
    groups.get(key)!.count += 1;
  }
  const uploads = await store.uploads();
  return {
    user_id: account.userId,
    device_id: account.deviceId,
    session: await account.sessionState(),
    stopped: await store.get<string | null>('stopped', null),
    registered: await store.get('registered', false),
    cursor: await store.get<number | null>('cursor', null),
    full_resyncs: await store.get('full_resyncs', 0),
    snapshot_unfinished: await account.snapshotUnfinished(),
    last_sync_at: await store.get<string | null>('last_sync_at', null),
    last_sync_error: await store.get<string | null>('last_sync_error_code', null),
    clock_skew_seconds: await store.get<number | null>('clock_skew_seconds', null),
    server_time_skew_seconds: await store.get<number | null>('server_time_skew_seconds', null),
    outbox: {
      total: ops.length,
      paused: ops.filter((op) => op.paused).length,
      oldest_created_at: ops[0] ? safe(ops[0].createdAt) : null,
      groups: [...groups.values()].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    },
    uploads: { queued: uploads.length, failing: uploads.filter((u) => u.attempts > 0).length },
    assets: count((await store.rows('assets')).map((a) => safe(a.state))),
    notices: count((await store.notices()).map((n) => safe(n.kind))),
    processing_failures: await processingFailures(account),
  };
}

export async function buildDiagnostics(
  install: Install,
  log: RingLog,
  env: { appVersion: string; online: boolean; now: () => number },
): Promise<Diagnostics> {
  const unassigned = await install.unassigned();
  return {
    format: DIAGNOSTICS_FORMAT,
    exported_at: new Date(env.now()).toISOString(),
    app_version: safe(env.appVersion),
    platform: 'firefox',
    online: env.online,
    account: install.active ? await summarizeAccount(install.active) : null,
    unassigned_outbox: (await unassigned.store.outbox()).length,
    log: await log.entries(),
  };
}

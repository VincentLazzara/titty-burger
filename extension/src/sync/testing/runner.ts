// TypeScript scenario driver: runs tools/fixtures/sync-scenarios/<id>.json against the local stack
// with the real engine over fake-indexeddb. Format and rules: schema.json in that directory and
// docs/dev-plan/02 "Scenario fixtures". tools/syncsim/scenario.py is the reference. Test code only.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { REPO_ROOT } from '../../blob/test-stack';
import type { AssetRole } from '../../blob/blobstore';
import { MemoryKeyValueStore } from '../auth';
import { Account, NetworkError, Offline, SessionInvalid, SyncStopped } from '../engine';
import { leaves, type Row } from '../merge';
import { uuid7 } from '../hlc';
import { Install } from '../install';
import { TestStack, type ScenarioUser } from './stack';
import { Worker } from './worker';

const SCENARIOS = `${REPO_ROOT}tools/fixtures/sync-scenarios`;
const NETWORK_STEPS = new Set([
  'sync',
  'push',
  'pull',
  'upload',
  'interrupt_upload',
  'download',
  'full_resync',
]);
const NO_USERS_CRON = new Set(['schedule_storage_gc', 'schedule_mirror', 'dispatch_due_reminders']);

type Json = Record<string, unknown>;
type Step = Json & { do: string; device?: string };
/** The step keys that localStep reads (schema.json $defs/step). */
type StepFields = Json & {
  entity: string;
  ref: string;
  item: string;
  collection: string;
  tag: string;
  body: string;
  content: string;
  user: string;
  name: string;
  combine: string;
  keep?: string;
  kind?: string;
  fields?: Json;
  seconds: number;
};
type Expectation = Json;

interface Scenario {
  id: string;
  users: string[];
  devices: { name: string; user: string; platform?: string }[];
  steps: Step[];
  expect?: Expectation[];
}

export class ScenarioFailed extends Error {}

export function scenarioIds(): string[] {
  return readdirSync(SCENARIOS)
    .filter((f) => f.endsWith('.json') && f !== 'schema.json')
    .map((f) => f.slice(0, -5))
    .sort();
}

export function loadScenario(id: string): Scenario {
  return JSON.parse(readFileSync(`${SCENARIOS}/${id}.json`, 'utf8')) as Scenario;
}

/** One install with its own IndexedDB factory, key-value store, network and clock. */
export class SimDevice {
  online = true;
  clockOffsetMs = 0;
  dropNextPushResponse = false;
  interruptTransfers = false;
  /** The device is online, but requests to the auth server fail (network down, Auth outage). */
  authUnreachable = false;
  readonly kv = new MemoryKeyValueStore();
  readonly idb = { indexedDB: new IDBFactory(), IDBKeyRange };
  readonly install: Install;

  constructor(
    stack: TestStack,
    readonly name: string,
    readonly platform: string,
  ) {
    this.install = new Install({
      supabaseUrl: stack.url,
      anonKey: stack.anonKey,
      fetch: (input, init) => this.fetch(input, init),
      now: () => Date.now() + this.clockOffsetMs,
      online: () => this.online,
      platform,
      deviceName: name,
      idb: this.idb,
      kv: this.kv,
    });
  }

  private async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = input instanceof Request ? input.url : String(input);
    if (!this.online) throw new TypeError('NetworkError when attempting to fetch resource.');
    if (this.authUnreachable && url.includes('/auth/v1/')) {
      throw new TypeError('NetworkError when attempting to fetch resource.');
    }
    if (this.interruptTransfers && url.includes('/storage/v1/upload/resumable')) {
      throw new TypeError('the connection dropped during the transfer');
    }
    const res = await fetch(input, init);
    if (this.dropNextPushResponse && url.endsWith('/rest/v1/rpc/sync_push')) {
      this.dropNextPushResponse = false;
      await res.body?.cancel();
      throw new TypeError('the push response was lost');
    }
    return res;
  }

  async restart(): Promise<void> {
    this.dropNextPushResponse = false;
    this.interruptTransfers = false;
    await this.install.restart();
  }
}

/**
 * The server stops accepting the device's session: the refresh token is revoked and the stored
 * access token becomes unusable. The client learns it on its next request.
 */
export async function expireSession(dev: SimDevice, stack: TestStack): Promise<void> {
  const key = dev.install.auth.storageKey;
  const raw = await dev.kv.get(key);
  if (!raw) return;
  const session = JSON.parse(raw) as { access_token: string };
  if (dev.online) await stack.logout(session.access_token);
  session.access_token = `expired.${session.access_token.slice(-16)}`;
  await dev.kv.set(key, JSON.stringify(session));
}

export class Runner {
  readonly users = new Map<string, ScenarioUser>();
  readonly devices = new Map<string, SimDevice>();
  readonly refs = new Map<string, string>();
  readonly log: string[] = [];
  private worker!: Worker;
  private readonly tokens = new Map<string, string>();

  constructor(
    readonly stack: TestStack,
    readonly scenario: Scenario,
  ) {}

  async run(): Promise<void> {
    try {
      await this.setup();
      for (const [n, step] of this.scenario.steps.entries()) await this.step(n, step);
      await this.check(this.scenario.expect ?? [], 'expect');
    } finally {
      await this.teardown();
    }
  }

  private async setup(): Promise<void> {
    for (const name of this.scenario.users) {
      this.users.set(name, await this.stack.createUser(name));
    }
    this.worker = new Worker(this.stack, new Set([...this.users.values()].map((u) => u.id)));
    for (const spec of this.scenario.devices) {
      const device = new SimDevice(this.stack, spec.name, spec.platform ?? 'mac');
      this.devices.set(spec.name, device);
      const user = this.users.get(spec.user)!;
      await device.install.signInWithPassword(user.email, user.password);
    }
  }

  private async teardown(): Promise<void> {
    for (const device of this.devices.values()) device.install.close();
    for (const user of this.users.values()) {
      await this.stack.deleteUser(user.id).catch(() => undefined);
    }
  }

  // -- values -----------------------------------------------------------------------------

  ref(name: string): string {
    let id = this.refs.get(name);
    if (!id) {
      id = uuid7();
      this.refs.set(name, id);
    }
    return id;
  }

  private async resolve(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((v) => this.resolve(v)));
    if (value && typeof value === 'object') {
      const obj = value as Json;
      if ('$ref' in obj) return this.ref(obj.$ref as string);
      if ('$user' in obj) {
        return this.users.get(obj.$user as string)!.id + ((obj.suffix as string | undefined) ?? '');
      }
      if ('$device' in obj) {
        return (await this.account(obj.$device as string, obj.user as string | undefined)).deviceId;
      }
      const out: Json = {};
      for (const [k, v] of Object.entries(obj)) out[k] = await this.resolve(v);
      return out;
    }
    return value;
  }

  private async account(device: string, user?: string): Promise<Account> {
    const dev = this.devices.get(device)!;
    if (user !== undefined) return dev.install.account(this.users.get(user)!.id);
    if (!dev.install.active) throw new ScenarioFailed(`${device} has no signed-in account`);
    return dev.install.active;
  }

  private dev(step: Step): SimDevice {
    return this.devices.get(step.device!)!;
  }

  // -- steps ------------------------------------------------------------------------------

  private async step(n: number, step: Step): Promise<void> {
    const where = `step ${n} (${step.do}${step.device ? ` ${step.device}` : ''})`;
    this.log.push(where);
    try {
      if (NETWORK_STEPS.has(step.do)) {
        try {
          await this.networkStep(step);
        } catch (error) {
          if (
            error instanceof Offline ||
            error instanceof SessionInvalid ||
            error instanceof SyncStopped ||
            error instanceof NetworkError
          ) {
            this.log.push(`  ${error.constructor.name}: nothing more was sent`);
          } else {
            throw error;
          }
        }
      } else {
        await this.localStep(step);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ScenarioFailed(`${this.scenario.id} ${where}: ${message}`, { cause: error });
    }
  }

  private async networkStep(step: Step): Promise<void> {
    const acc = await this.account(step.device!);
    const dev = this.dev(step);
    switch (step.do) {
      case 'sync':
        return acc.sync();
      case 'push':
        await acc.push();
        return;
      case 'pull':
        return acc.pull();
      case 'full_resync':
        await acc.fullResync({
          pageLimit: step.page_limit as number | undefined,
          stopAfterPages: step.stop_after_pages as number | undefined,
        });
        if (!(await acc.snapshotUnfinished())) await acc.pull();
        return;
      case 'upload':
        return acc.upload(step.asset ? this.ref(step.asset as string) : undefined);
      case 'interrupt_upload':
        dev.interruptTransfers = true;
        try {
          return await acc.upload(step.asset ? this.ref(step.asset as string) : undefined);
        } finally {
          dev.interruptTransfers = false;
        }
      case 'download':
        return acc.download({
          assetId: step.asset ? this.ref(step.asset as string) : undefined,
          itemId: step.item ? this.ref(step.item as string) : undefined,
        });
    }
  }

  private async localStep(step: Step): Promise<void> {
    const s = step as unknown as StepFields;
    switch (step.do) {
      case 'create':
      case 'update': {
        const acc = await this.account(step.device!);
        // The one user_settings row's id is the user's id (WP-10.28).
        if (s.entity === 'user_settings' && !this.refs.has(s.ref)) this.refs.set(s.ref, acc.userId);
        return acc.write(s.entity, this.ref(s.ref), (await this.resolve(s.fields)) as Json);
      }
      case 'delete':
        return (await this.account(step.device!)).delete(s.entity, this.ref(s.ref));
      case 'restore':
        return (await this.account(step.device!)).restore(this.ref(s.ref));
      case 'purge':
        return (await this.account(step.device!)).purge(this.ref(s.ref));
      case 'add_to_collection':
        return (await this.account(step.device!)).addToCollection(
          this.ref(s.item),
          this.ref(s.collection),
          this.ref(s.ref ?? `_${uuid7()}`),
        );
      case 'remove_from_collection':
        return (await this.account(step.device!)).removeFromCollection(
          this.ref(s.item),
          this.ref(s.collection),
        );
      case 'add_tag':
        return (await this.account(step.device!)).addTag(
          this.ref(s.item),
          s.tag,
          this.ref(s.ref ?? `_${uuid7()}`),
        );
      case 'remove_tag':
        return (await this.account(step.device!)).removeTag(this.ref(s.item), s.tag);
      case 'edit_note': {
        const acc = await this.account(step.device!);
        const name = s.ref as string | undefined;
        const bound = name ? this.refs.get(name) : undefined;
        const rev = await acc.editNote(this.ref(s.item), s.body, bound ?? uuid7());
        if (name) {
          if (bound && bound !== rev)
            throw new ScenarioFailed(`ref ${name} is bound to another revision`);
          this.refs.set(name, rev);
        }
        return;
      }
      case 'resolve_conflict':
        return (await this.account(step.device!)).resolveConflict(
          this.ref(s.item),
          s.keep !== undefined ? { keep: this.ref(s.keep) } : { combine: s.combine },
          this.ref(s.ref ?? `_${uuid7()}`),
        );
      case 'attach_asset':
        return (await this.account(step.device!)).attachAsset(
          this.ref(s.item),
          this.ref(s.ref),
          s.role as AssetRole,
          new TextEncoder().encode(s.content),
          { fields: (await this.resolve(s.fields ?? {})) as Json, cover: Boolean(s.cover) },
        );
      case 'drop_next_ack':
        this.dev(step).dropNextPushResponse = true;
        return;
      case 'offline':
        this.dev(step).online = false;
        return;
      case 'online':
        this.dev(step).online = true;
        return;
      case 'clock_offset':
        this.dev(step).clockOffsetMs = Math.round((s.seconds as number) * 1000);
        return;
      case 'expire_session':
        return expireSession(this.dev(step), this.stack);
      case 'sign_in': {
        const user = this.users.get(s.user)!;
        await this.dev(step).install.signInWithPassword(user.email, user.password);
        return;
      }
      case 'switch_account': {
        const dev = this.dev(step);
        await dev.install.signOut();
        const user = this.users.get(s.user)!;
        await dev.install.signInWithPassword(user.email, user.password);
        return;
      }
      case 'sign_out':
        return this.dev(step).install.signOut();
      case 'restart':
        return this.dev(step).restart();
      case 'discard':
        return (await this.account(step.device!)).discard(s.kind as string | undefined);
      case 'retry':
        return (await this.account(step.device!)).retry();
      case 'run_cron': {
        const p: Json = { name: s.name };
        if (!NO_USERS_CRON.has(s.name)) p.users = [...this.users.values()].map((u) => u.id);
        if ('at' in s) p.now = s.at;
        await this.stack.serviceRpc('test_run_cron', p);
        return;
      }
      case 'assistant': {
        const change = {
          client_change_id: randomUUID(),
          entity: s.entity,
          id: this.ref(s.ref as string),
          op: 'upsert',
          fields: await this.resolve(s.fields),
        };
        const res = (await this.stack.request('POST', '/rest/v1/rpc/assistant_apply', {
          body: { p: { protocol_version: 2, changes: [change] } },
          token: await this.token(s.user as string),
        })) as { acks: { status: string }[] };
        if (res.acks[0]?.status !== 'applied') {
          throw new ScenarioFailed(`assistant_apply answered ${JSON.stringify(res.acks[0])}`);
        }
        return;
      }
      case 'worker':
        return this.workerStep(s);
      case 'check':
        return this.check(s.expect as Expectation[], 'check');
      default:
        throw new ScenarioFailed(`unknown step ${step.do}`);
    }
  }

  private async workerStep(s: Json): Promise<void> {
    const item = s.item ? this.ref(s.item as string) : null;
    const action = s.action as string;
    const queue = s.queue as string;
    let result: Json;
    if (action === 'claim') result = { claimed: await this.worker.claim(queue) };
    else if (action === 'complete') result = await this.worker.complete(queue, item);
    else {
      result = await this.worker.fail(queue, item, {
        retryable: (s.retryable as boolean | undefined) ?? true,
        outcome: s.outcome as string | undefined,
        error: (s.error as string | undefined) ?? 'simulated',
      });
    }
    for (const [key, expected] of Object.entries((s.result as Json | undefined) ?? {})) {
      if (result[key] !== expected) {
        throw new ScenarioFailed(
          `worker ${action} ${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`,
        );
      }
    }
    if (
      !('result' in s) &&
      action !== 'claim' &&
      !['done', 'queued', 'failed'].includes(result.status as string)
    ) {
      throw new ScenarioFailed(`worker ${action}: ${JSON.stringify(result)}`);
    }
  }

  // -- expectations -----------------------------------------------------------------------

  private async check(expectations: Expectation[], label: string): Promise<void> {
    const failures: string[] = [];
    for (const [n, exp] of expectations.entries()) {
      for (const error of await this.expect(exp)) {
        failures.push(`${label}[${n}] ${JSON.stringify(exp)}: ${error}`);
      }
    }
    if (failures.length) throw new ScenarioFailed(failures.join('\n'));
  }

  private devicesOf(exp: Expectation): string[] {
    const names = exp.device;
    if (names === '*') return [...this.devices.keys()];
    return Array.isArray(names) ? (names as string[]) : [names as string];
  }

  private async expect(exp: Expectation): Promise<string[]> {
    if ('visible_to' in exp) return this.expectVisible(exp);
    if ('job' in exp) return this.expectJob(exp);
    if ('objects' in exp) return this.expectObjects(exp);
    if (exp.server_row) return this.expectRows(exp, await this.serverRows(exp), 'server');
    const errors: string[] = [];
    for (const name of this.devicesOf(exp)) {
      const acc = await this.account(name, exp.account as string | undefined);
      for (const error of await this.expectDevice(exp, acc, name)) errors.push(`${name}: ${error}`);
    }
    return errors;
  }

  private async expectDevice(exp: Expectation, acc: Account, name: string): Promise<string[]> {
    const errors: string[] = [];
    const store = acc.store;
    if ('entity' in exp || 'asset_state' in exp || 'local_bytes' in exp) {
      errors.push(...(await this.expectRows(exp, await this.deviceRows(exp, acc), 'local', acc)));
    }
    if ('item' in exp) errors.push(...(await this.expectItem(exp, acc)));
    const outbox = await store.outbox();
    if ('outbox_empty' in exp && (outbox.length === 0) !== exp.outbox_empty) {
      errors.push(`outbox: ${JSON.stringify(outbox.map((o) => [o.entity, o.op, o.paused]))}`);
    }
    if ('outbox_status' in exp) {
      const got: Record<string, number> = {
        pending: outbox.filter((o) => o.paused === null).length,
        paused: outbox.filter((o) => o.paused !== null).length,
      };
      const want = exp.outbox_status as Record<string, number>;
      if (Object.entries(want).some(([k, v]) => got[k] !== v)) {
        errors.push(`outbox_status: ${JSON.stringify(got)}`);
      }
    }
    if ('needs_attention' in exp) {
      const kinds = await acc.attention();
      const want = exp.needs_attention;
      const ok =
        typeof want === 'number'
          ? kinds.length === want
          : JSON.stringify(kinds) === JSON.stringify([...(want as string[])].sort());
      if (!ok) errors.push(`needs_attention: ${JSON.stringify(kinds)}`);
    }
    if ('clock_skew_warning' in exp) {
      const skew = await store.get('clock_skew_seconds', null);
      if ((skew !== null) !== exp.clock_skew_warning) errors.push(`clock_skew_seconds: ${skew}`);
    }
    if ('upload_queue' in exp) {
      const uploads = await store.uploads();
      if (uploads.length !== exp.upload_queue) {
        errors.push(`upload_queue: ${JSON.stringify(uploads)}`);
      }
    }
    if ('full_resyncs' in exp) {
      const got = await store.get('full_resyncs', 0);
      if (got !== exp.full_resyncs) errors.push(`full_resyncs: ${got}`);
    }
    if ('active_account' in exp) {
      const active = this.devices.get(name)!.install.active;
      const got = [...this.users.entries()].find(([, u]) => u.id === active?.userId)?.[0] ?? null;
      if (got !== exp.active_account) errors.push(`active_account: ${got}`);
    }
    if ('session' in exp) {
      const got = await acc.sessionState();
      if (got !== exp.session) errors.push(`session: ${got}`);
    }
    return errors;
  }

  private async deviceRows(exp: Expectation, acc: Account): Promise<Row[]> {
    const entity = (exp.entity as string | undefined) ?? 'assets';
    if ('ref' in exp) {
      const row = await acc.store.row(entity, this.ref(exp.ref as string));
      return row ? [row] : [];
    }
    const where = (await this.resolve(exp.where ?? {})) as Json;
    return (await acc.store.rows(entity)).filter((r) =>
      Object.entries(where).every(([k, v]) => match(v, r[k] ?? null)),
    );
  }

  private async serverRows(exp: Expectation): Promise<Json[]> {
    const entity = (exp.entity as string | undefined) ?? 'assets';
    const filters: Record<string, string> = {};
    if ('ref' in exp) {
      filters.id = `eq.${this.ref(exp.ref as string)}`;
    } else {
      for (const [key, value] of Object.entries((await this.resolve(exp.where)) as Json)) {
        filters[key] = value === null ? 'is.null' : `eq.${String(value)}`;
      }
    }
    return this.stack.select(entity, filters);
  }

  private async expectRows(
    exp: Expectation,
    rows: Json[],
    label: string,
    acc?: Account,
  ): Promise<string[]> {
    const errors: string[] = [];
    if ('count' in exp && rows.length !== exp.count) {
      errors.push(`${label} count ${rows.length}: ${JSON.stringify(rows.map((r) => r.id))}`);
    }
    if ('absent' in exp && (rows.length === 0) !== exp.absent) {
      errors.push(`${label} row ${rows.length ? 'exists' : 'is absent'}`);
    }
    const checks = ['fields', 'deleted', 'purged', 'asset_state', 'local_bytes'].filter(
      (k) => k in exp,
    );
    if (checks.length && !rows.length && !exp.absent) errors.push(`${label} row is absent`);
    const fields = (await this.resolve(exp.fields ?? {})) as Json;
    for (const row of rows) {
      for (const [key, value] of Object.entries(fields)) {
        if (!match(value, row[key] ?? null)) {
          errors.push(
            `${label} ${key} = ${JSON.stringify(row[key])}, expected ${JSON.stringify(value)}`,
          );
        }
      }
      if ('deleted' in exp && (row.deleted_at != null) !== exp.deleted) {
        errors.push(`${label} deleted_at = ${JSON.stringify(row.deleted_at)}`);
      }
      if ('purged' in exp && (row.purged_at != null) !== exp.purged) {
        errors.push(`${label} purged_at = ${JSON.stringify(row.purged_at)}`);
      }
      if ('asset_state' in exp && row.state !== exp.asset_state) {
        errors.push(`${label} asset state = ${JSON.stringify(row.state)}`);
      }
      if ('local_bytes' in exp && acc) {
        const held = await acc.store.hasBytes(row.id as string);
        if (held !== exp.local_bytes) errors.push(`local bytes of ${row.id}: ${held}`);
      }
    }
    return errors;
  }

  private async expectItem(exp: Expectation, acc: Account): Promise<string[]> {
    const itemId = this.ref(exp.item as string);
    const errors: string[] = [];
    if ('leaves' in exp || 'leaf_bodies' in exp) {
      const current = leaves(await acc.revisions(itemId));
      if ('leaves' in exp && current.length !== exp.leaves) {
        errors.push(`leaves: ${current.length}`);
      }
      const bodies = current.map((r) => r.body_md as string).sort();
      if (
        'leaf_bodies' in exp &&
        JSON.stringify(bodies) !== JSON.stringify([...(exp.leaf_bodies as string[])].sort())
      ) {
        errors.push(`leaf_bodies: ${JSON.stringify(bodies)}`);
      }
    }
    if ('conflict' in exp) {
      const got = (await acc.store.row('items', itemId))?.conflict;
      if (Boolean(got) !== exp.conflict) errors.push(`conflict: ${got}`);
    }
    const live = async (entity: string, key: string) =>
      [
        ...new Set(
          (await acc.store.rowsOfItem(entity, itemId))
            .filter((r) => r.deleted_at == null)
            .map((r) => r[key] as string),
        ),
      ].sort();
    if ('tags' in exp) {
      const got = await live('item_tags', 'tag_norm');
      const want = [...(exp.tags as string[])].sort();
      if (JSON.stringify(got) !== JSON.stringify(want)) errors.push(`tags: ${JSON.stringify(got)}`);
    }
    if ('collections' in exp) {
      const got = await live('item_collections', 'collection_id');
      const want = (exp.collections as string[]).map((c) => this.ref(c)).sort();
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        errors.push(`collections: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
      }
    }
    const statusKeys = (['sync', 'content', 'available_offline'] as const).filter((k) => k in exp);
    if (statusKeys.length) {
      const status = await acc.itemStatus(itemId);
      for (const key of statusKeys) {
        if (status[key] !== exp[key]) errors.push(`${key}: ${status[key]}`);
      }
    }
    return errors;
  }

  private async token(user: string): Promise<string> {
    let token = this.tokens.get(user);
    if (!token) {
      const u = this.users.get(user)!;
      token = await this.stack.signIn(u.email, u.password);
      this.tokens.set(user, token);
    }
    return token;
  }

  private async expectVisible(exp: Expectation): Promise<string[]> {
    const rowId = this.ref(exp.ref as string);
    const got: string[] = [];
    for (const name of this.users.keys()) {
      const rows = await this.stack.select(
        exp.entity as string,
        { id: `eq.${rowId}` },
        await this.token(name),
      );
      if (rows.length) got.push(name);
    }
    got.sort();
    const want = [...(exp.visible_to as string[])].sort();
    return JSON.stringify(got) === JSON.stringify(want)
      ? []
      : [`visible_to: ${JSON.stringify(got)}`];
  }

  private async expectJob(exp: Expectation): Promise<string[]> {
    const spec = exp.job as { item: string; kind: string };
    const res = await this.stack.serviceRpc('test_jobs', {
      item_id: this.ref(spec.item),
      kind: spec.kind,
    });
    const jobs = res.jobs as { state: string; attempts: number }[];
    const states = jobs.map((j) => j.state);
    const errors: string[] = [];
    if ('job_states' in exp && JSON.stringify(states) !== JSON.stringify(exp.job_states)) {
      errors.push(`job_states: ${JSON.stringify(states)}`);
    }
    if ('job_state' in exp && (states.at(-1) ?? null) !== exp.job_state) {
      errors.push(`job_state: ${JSON.stringify(states)}`);
    }
    if ('job_attempts' in exp && (jobs.at(-1)?.attempts ?? null) !== exp.job_attempts) {
      errors.push(`job_attempts: ${JSON.stringify(jobs.map((j) => j.attempts))}`);
    }
    return errors;
  }

  private async expectObjects(exp: Expectation): Promise<string[]> {
    const spec = exp.objects as { user: string; bucket: string };
    const uid = this.users.get(spec.user)!.id;
    const names = (await this.stack.listObjects(spec.bucket, `${uid}/`))
      .filter((o) => o.id)
      .map((o) => o.name);
    return names.length === exp.count ? [] : [`objects: ${JSON.stringify(names)}`];
  }
}

/** Expected-value matching (schema.json rowChecks): numbers by value, objects and arrays whole. */
export function match(expected: unknown, actual: unknown): boolean {
  if (expected && typeof expected === 'object' && (expected as Json).$not_null === true) {
    return actual !== null && actual !== undefined;
  }
  if (typeof expected === 'boolean' || typeof actual === 'boolean') return expected === actual;
  if (typeof expected === 'number' && (typeof actual === 'number' || typeof actual === 'string')) {
    return expected === Number(actual);
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return expected.length === actual.length && expected.every((e, i) => match(e, actual[i]));
  }
  if (expected && actual && typeof expected === 'object' && typeof actual === 'object') {
    const ek = Object.keys(expected).sort();
    const ak = Object.keys(actual).sort();
    return (
      JSON.stringify(ek) === JSON.stringify(ak) &&
      ek.every((k) => match((expected as Json)[k], (actual as Json)[k]))
    );
  }
  return expected === actual;
}

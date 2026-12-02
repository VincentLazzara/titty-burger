// vitest:log_ring (WP-0.12): the ring is bounded, survives an event-page restart, keeps content
// out, and the diagnostics export has no titles, notes, URLs or image bytes.
import { readFileSync } from 'node:fs';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { MemoryKeyValueStore, type KeyValueStore } from '../sync/auth';
import { uuid7 } from '../sync/hlc';
import { Install } from '../sync/install';
import { buildDiagnostics } from './diagnostics';
import {
  errorFields,
  LOG_CAPACITY,
  LOG_KEY,
  MAX_FIELDS,
  REDACTION,
  redactField,
  RingLog,
  type LogEntry,
} from './log';

interface RedactionFixture {
  key_words: string[];
  max_chars: number;
  rules: { name: string; pattern: string; flags: string; replace: string }[];
  cases: { name: string; key: string; value: string | number | boolean | null; expect: unknown }[];
}

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../tools/fixtures/log-redaction-cases.json', import.meta.url),
    'utf8',
  ),
) as RedactionFixture;

describe('redaction rules', () => {
  it('are the rules of the fixture', () => {
    expect(REDACTION.keyWords).toEqual(fixture.key_words);
    expect(REDACTION.maxChars).toBe(fixture.max_chars);
    expect(REDACTION.rules).toEqual(fixture.rules);
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(redactField(c.key, c.value)).toEqual(c.expect);
  });
});

describe('RingLog', () => {
  it('keeps the last 1000 entries and drops the oldest', async () => {
    const store = new MemoryKeyValueStore();
    const log = new RingLog(store);
    for (let i = 1; i <= 1200; i++) log.info('test', 'tick', { i });
    const entries = await log.entries();
    expect(entries).toHaveLength(LOG_CAPACITY);
    expect(entries[0].n).toBe(201);
    expect(entries.at(-1)!.n).toBe(1200);
    expect(entries.map((e) => e.fields.i)).toEqual(Array.from({ length: 1000 }, (_, k) => 201 + k));
    expect(store.values.get(LOG_KEY)!.length).toBeLessThan(400_000);
  });

  it('bounds one entry: field count, key length, string length and value types', async () => {
    const log = new RingLog(new MemoryKeyValueStore());
    const fields = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`f${i}`, 'x'.repeat(500)]),
    );
    log.info('test', 'wide', { ...fields, [`k${'y'.repeat(100)}`]: 1 });
    log.info('test', 'objects', { a: { nested: 1 } as never, b: Infinity, c: undefined });
    const [wide, objects] = await log.entries();
    expect(Object.keys(wide.fields)).toHaveLength(MAX_FIELDS);
    expect(Object.values(wide.fields).every((v) => String(v).length <= 121)).toBe(true);
    expect(objects.fields).toEqual({ a: '[omitted]', b: null });
  });

  it('keeps every entry of concurrent callers, in order, once', async () => {
    const log = new RingLog(new MemoryKeyValueStore());
    await Promise.all(
      Array.from({ length: 20 }, async (_, task) => {
        for (let i = 0; i < 10; i++) {
          log.info('test', 'step', { task, i });
          await Promise.resolve();
        }
      }),
    );
    const entries = await log.entries();
    expect(entries.map((e) => e.n)).toEqual(Array.from({ length: 200 }, (_, k) => k + 1));
    const seen = new Set(entries.map((e) => `${e.fields.task}/${e.fields.i}`));
    expect(seen.size).toBe(200);
  });

  it('continues the same ring after an event-page restart', async () => {
    const store = new MemoryKeyValueStore();
    const before = new RingLog(store);
    for (let i = 0; i < 30; i++) before.info('test', 'before', { i });
    await before.flush();

    const after = new RingLog(store);
    after.warn('test', 'after');
    const entries = await after.entries();
    expect(entries).toHaveLength(31);
    expect(entries.at(-1)).toMatchObject({ n: 31, level: 'warn', event: 'after' });
    expect(entries[0]).toMatchObject({ n: 1, event: 'before' });
  });

  it('keeps titles, notes, URLs and tokens out of every entry', async () => {
    const log = new RingLog(new MemoryKeyValueStore());
    log.error('sync', 'push failed for https://shop.example.com/lamp', {
      title: 'Blue lamp',
      body_md: 'my private note',
      source_url: 'https://shop.example.com/lamp',
      authorization: 'Bearer abc.def.ghi',
      access_token: 'abc',
      detail: 'GET https://shop.example.com/lamp?id=7 gave 500 for ana@example.com',
      status: 'invalid',
    });
    const [entry] = await log.entries();
    const text = JSON.stringify(entry);
    for (const secret of ['Blue lamp', 'private note', 'shop.example.com', 'abc', 'ana@']) {
      expect(text).not.toContain(secret);
    }
    expect(entry.fields).toMatchObject({
      title: '[redacted]',
      source_url: '[redacted]',
      authorization: '[redacted]',
      detail: 'GET [url] gave 500 for [email]',
      status: 'invalid',
    });
  });

  it('logs an error by class and code, not by message', () => {
    const error = Object.assign(new TypeError('NetworkError for https://x.example/a?token=1'), {
      status: 503,
      code: 'unavailable',
    });
    expect(errorFields(error)).toEqual({ error: 'TypeError', code: 'unavailable', status: 503 });
    expect(errorFields('a string with https://x.example')).toEqual({ error: 'string' });
  });

  it('survives a corrupt value and a failing store', async () => {
    const store = new MemoryKeyValueStore();
    store.values.set(LOG_KEY, '{not json');
    const log = new RingLog(store);
    log.info('test', 'first');
    expect(await log.entries()).toMatchObject([{ n: 1, event: 'first' }]);

    let failing = true;
    const flaky: KeyValueStore = {
      get: (key) => store.get(key),
      remove: (key) => store.remove(key),
      set: async (key, value) => {
        if (failing) throw new Error('quota');
        await store.set(key, value);
      },
    };
    const other = new RingLog(flaky);
    other.info('test', 'lost');
    await other.flush();
    failing = false;
    other.info('test', 'kept');
    expect((await other.entries()).map((e) => e.event)).toEqual(['first', 'kept']);
  });
});

const SECRETS = {
  title: 'Blue lamp from Hay',
  note: 'call the landlord about the lamp',
  url: 'https://shop.example.com/lamp?id=77',
  pausedDetail: 'title Blue lamp from Hay is too long for https://shop.example.com/lamp',
  bytes: 'LAMP-IMAGE-BYTES-0123456789',
  error: 'The saved page has no article text at https://shop.example.com/lamp.',
  uploadError: 'upload to https://storage.example.com/lamp failed',
};

function newInstall(
  kv: KeyValueStore,
  idb: { indexedDB: IDBFactory; IDBKeyRange: typeof IDBKeyRange },
) {
  return new Install({
    supabaseUrl: 'http://stack.invalid',
    anonKey: 'anon',
    fetch: () => Promise.reject(new TypeError('offline')),
    now: () => Date.now(),
    online: () => false,
    platform: 'firefox',
    deviceName: 'Firefox',
    kv,
    idb,
  });
}

describe('diagnostics export', () => {
  it('has state, outbox summary and failures, and no content; it works after a restart', async () => {
    const kv = new MemoryKeyValueStore();
    const idb = { indexedDB: new IDBFactory(), IDBKeyRange };
    const user = uuid7();
    let install = await newInstall(kv, idb).load();
    let log = new RingLog(kv);
    const account = await install.activate(user);

    const item = uuid7();
    const asset = uuid7();
    await account.write('items', item, {
      type: 'image',
      title: SECRETS.title,
      source_url: SECRETS.url,
      source_title: SECRETS.title,
    });
    await account.editNote(item, SECRETS.note);
    await account.attachAsset(item, asset, 'original', new TextEncoder().encode(SECRETS.bytes), {
      cover: true,
    });
    const [first] = await account.store.outbox();
    await account.store.pauseOp(first.clientChangeId, 'invalid', { detail: SECRETS.pausedDetail });
    await account.store.noteError([first.clientChangeId], SECRETS.uploadError);
    await account.store.uploadFailed(asset, SECRETS.uploadError);
    await account.store.saveRow('reading_content', {
      id: item,
      state: 'failed',
      error: SECRETS.error,
      field_versions: {},
    });
    await account.store.put('last_sync_error', SECRETS.error);
    await account.store.put('last_sync_error_code', 'HttpError');
    log.warn('sync', 'http_error', { rpc: 'sync_push', status: 500, title: SECRETS.title });

    const env = { appVersion: '0.1.0', online: false, now: () => Date.UTC(2026, 9, 5) };
    const first_export = await buildDiagnostics(install, log, env);
    // The event page restarts: memory is lost, storage.local and the databases stay.
    install.close();
    install = await newInstall(kv, idb).load();
    log = new RingLog(kv);
    log.info('background', 'start');
    const second_export = await buildDiagnostics(install, log, env);

    expect(first_export.log).toHaveLength(1);
    expect(second_export.log.map((e: LogEntry) => e.event)).toEqual(['http_error', 'start']);

    const text = JSON.stringify(second_export);
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    expect(text).not.toContain('shop.example.com');
    expect(text).not.toContain('storage.example.com');

    const summary = second_export.account!;
    expect(summary).toMatchObject({
      user_id: user,
      session: 'valid',
      last_sync_error: 'HttpError',
      outbox: { total: 4, paused: 1 },
      uploads: { queued: 1, failing: 1 },
      assets: { pending_upload: 1 },
      processing_failures: [{ entity: 'reading_content', id: item, state: 'failed' }],
    });
    expect(summary.outbox.groups).toContainEqual({
      entity: 'items',
      op: 'upsert',
      paused: 'invalid',
      attempts: 0,
      count: 1,
    });
    install.close();
  });
});

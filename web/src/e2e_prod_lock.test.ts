// vitest:e2e_prod_lock (p1-prodcopy, 2026-12-01): one writer at a time on the prod copy
// (web/e2e/prod_lock.ts). On 2026-12-01 a scratch restore spec wrote the copy at 07:20:49 and
// 07:23:50 UTC while a read-only sweep was looking at it: it deleted two notebook rows, purged three
// notes and wrote nine lines again, and nothing recorded who. Each test here uses its own
// directory for the copy (PROD_COPY_DIR in a real run), never the real .prod-copy, and a fake of
// the copy's database, except the last block, which reads a throwaway user on the local stack.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  breakStale,
  copyReader,
  forgetSeen,
  holdProdCopy,
  ProdCopyBusy,
  prodAccount,
  prodMode,
  readWritesLog,
  registerLook,
  takeWriteLock,
  type CopyBlock,
  type CopyChange,
  type CopyItem,
  type CopyReader,
} from '../e2e/prod_lock';

// global_setup.ts, with the build left out and the copy's database replaced by a test's fake.
const wiring = vi.hoisted(() => ({ reader: null as CopyReader | null }));
vi.mock('../e2e/harness', () => ({ buildWeb: () => undefined }));
vi.mock('../e2e/prod_lock', async (importOriginal) => {
  const real = await importOriginal<typeof import('../e2e/prod_lock')>();
  return {
    ...real,
    copyReader: (...args: Parameters<typeof real.copyReader>) =>
      wiring.reader ?? real.copyReader(...args),
  };
});

const WEB = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(WEB, '..');
const LOCK_MODULE = join(WEB, 'e2e/prod_lock.ts');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'saver-prod-lock-'));
});
afterEach(() => {
  wiring.reader = null;
  rmSync(dir, { recursive: true, force: true });
});

/** The pid of a process that has exited. */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;
const writer = (agent: string, extra: Partial<Parameters<typeof takeWriteLock>[0]> = {}) =>
  takeWriteLock({
    dir,
    agent,
    why: 'JOURNEYS_PROD=1',
    cmd: 'run e2e/web_journeys.spec.ts',
    ...extra,
  });

/** Runs `code` in its own Node process with the lock module as `m` (Node strips the types). */
function child(code: string, stdin: 'ignore' | 'pipe' = 'ignore') {
  return spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(LOCK_MODULE)});\n${code}`,
    ],
    { stdio: [stdin, 'pipe', 'pipe'] },
  );
}
const output = (p: ReturnType<typeof spawn>) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    let out = '';
    let err = '';
    p.stdout!.on('data', (d) => (out += d));
    p.stderr!.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err }));
  });

describe('one writer at a time on the prod copy', () => {
  it('refuses a second writer while the first holds the lock, and names the first', () => {
    const first = writer('journeys A');
    expect(existsSync(join(dir, 'LOCK'))).toBe(true);
    let refused: unknown;
    try {
      writer('probe B', { why: 'PROD_WRITE=1' });
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(ProdCopyBusy);
    const message = (refused as Error).message;
    expect(message).toContain('journeys A');
    expect(message).toContain(`pid ${process.pid}`);
    expect(message).toContain('JOURNEYS_PROD=1');
    expect(message).toContain(first.holder.started);
    // It is refused, not queued: the message says to run again.
    expect(message).not.toMatch(/\bwait/i);
    first.release();
    expect(existsSync(join(dir, 'LOCK'))).toBe(false);
    writer('probe B', { why: 'PROD_WRITE=1' }).release();
  });

  it('refuses a writer held by another live process, and takes the lock once it is gone', async () => {
    // A writer in its own process takes the lock and keeps running.
    const holder = child(
      `m.takeWriteLock({ dir: ${JSON.stringify(dir)}, agent: 'other agent', why: 'PROD_WRITE=1' });\n` +
        `console.log('held'); setInterval(() => {}, 1000);`,
    );
    await new Promise<void>((resolve) => holder.stdout!.once('data', () => resolve()));
    expect(() => writer('me')).toThrow(ProdCopyBusy);
    expect(() => writer('me')).toThrow(/other agent/);
    holder.kill('SIGKILL');
    await new Promise((resolve) => holder.once('close', resolve));
    // It died without letting go: its lock is stale and the next writer takes it over.
    const mine = writer('me');
    expect(mine.tookOver?.agent).toBe('other agent');
    mine.release();
  });

  it('takes over a stale lock whose pid is dead, and says so in the log', () => {
    const pid = deadPid();
    writeFileSync(
      join(dir, 'LOCK'),
      JSON.stringify({
        pid,
        agent: 'crashed run',
        why: 'PROD_WRITE=1',
        started: '2026-12-01T07:19:47Z',
      }),
    );
    const lock = writer('next run');
    expect(lock.tookOver).toMatchObject({ pid, agent: 'crashed run' });
    expect(JSON.parse(readFileSync(join(dir, 'LOCK'), 'utf8'))).toMatchObject({
      pid: process.pid,
      agent: 'next run',
    });
    lock.release();
    const [take] = readWritesLog(dir).filter((l) => l.event === 'take');
    expect(take).toMatchObject({ agent: 'next run', tookOver: { pid, agent: 'crashed run' } });
  });

  it('takes over a lock whose pid now belongs to a later process (a reused pid)', () => {
    // This process is alive, but it started long after this lock was taken: not the same process.
    writeFileSync(
      join(dir, 'LOCK'),
      JSON.stringify({ pid: process.pid, agent: 'old run', why: 'PROD_WRITE=1', started: '2001-01-01T00:00:00Z' }),
    );
    const lock = writer('next run');
    expect(lock.tookOver).toMatchObject({ pid: process.pid, agent: 'old run' });
    lock.release();
    // And a LOOK=1 place the same way.
    mkdirSync(join(dir, 'readers'));
    writeFileSync(
      join(dir, 'readers', `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, agent: 'old look', why: 'LOOK=1', started: '2001-01-01T00:00:00Z' }),
    );
    writer('next run').release();
  });

  it('lets exactly one writer win each time several start at the same instant', async () => {
    // Each racer waits for the same instant, round after round, so the takes overlap to the
    // microsecond; a winner holds the lock until the round ends. A check-then-write lock lets two win.
    const ROUNDS = 8;
    const RACERS = 6;
    const start = Date.now() + 2000;
    const racers = Array.from({ length: RACERS }, (_, i) =>
      child(
        `const until = (t) => { const s = new Int32Array(new SharedArrayBuffer(4));` +
          ` while (Date.now() < t - 3) Atomics.wait(s, 0, 0, 1); while (Date.now() < t) {} };\n` +
          `for (let r = 0; r < ${ROUNDS}; r++) { const at = ${start} + r * 250; until(at); let lock = null;` +
          ` try { lock = m.takeWriteLock({ dir: ${JSON.stringify(dir)}, agent: 'racer ${i}', why: 'PROD_WRITE=1' }); }` +
          ` catch (e) { if (!(e instanceof m.ProdCopyBusy)) throw e; }` +
          ` console.log(JSON.stringify({ r, won: lock !== null })); until(at + 180); lock?.release(); }`,
      ),
    );
    const runs = await Promise.all(racers.map(output));
    for (const run of runs) expect(run.err).toBe('');
    const answers = runs.flatMap((run) =>
      run.out
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { r: number; won: boolean }),
    );
    expect(answers).toHaveLength(ROUNDS * RACERS);
    for (let r = 0; r < ROUNDS; r++) {
      expect(answers.filter((a) => a.r === r && a.won), `round ${r}`).toHaveLength(1);
    }
  }, 30_000);

  it('a run that found the lock stale late leaves the lock another run took since alone', () => {
    // Two runs read the same stale lock. The first removes it and a new run takes the lock; then
    // the second, slower one gets to its removal. It must not move the new lock, even for a moment:
    // a third run could take the empty slot meanwhile, and two runs would write at once.
    const lock = join(dir, 'LOCK');
    const stale = JSON.stringify({ pid: deadPid(), agent: 'crashed', why: 'PROD_WRITE=1', started: 'x', token: 't1' });
    writeFileSync(lock, stale);
    breakStale(lock, stale);
    expect(existsSync(lock)).toBe(false);
    const fresh = writer('new run');
    const before = statSync(lock, { bigint: true });
    breakStale(lock, stale);
    const after = statSync(lock, { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.ctimeNs).toBe(before.ctimeNs);
    fresh.release();
  });

  it('releases only its own lock', () => {
    const old = writer('old run');
    // The old run's lock was taken over (as if it had been declared dead) by another run.
    writeFileSync(
      join(dir, 'LOCK'),
      JSON.stringify({
        pid: process.pid,
        agent: 'new run',
        why: 'PROD_WRITE=1',
        started: 'x',
        token: 'other',
      }),
    );
    old.release();
    expect(JSON.parse(readFileSync(join(dir, 'LOCK'), 'utf8')).agent).toBe('new run');
  });
});

describe('LOOK=1 and writers', () => {
  it('refuses LOOK=1 while a writer holds the lock, and lets it look once the writer is done', () => {
    const lock = writer('journeys A');
    expect(() => registerLook({ dir, agent: 'sweep' })).toThrow(ProdCopyBusy);
    expect(() => registerLook({ dir, agent: 'sweep' })).toThrow(/journeys A/);
    expect(() => registerLook({ dir, agent: 'sweep' })).not.toThrow(/\bwaits\b/);
    expect(existsSync(join(dir, 'readers', `${process.pid}.json`))).toBe(false);
    lock.release();
    const look = registerLook({ dir, agent: 'sweep' });
    look.release();
    expect(existsSync(join(dir, 'readers', `${process.pid}.json`))).toBe(false);
  });

  it('refuses a writer while a LOOK=1 run is looking, so nothing changes under it', () => {
    const look = registerLook({ dir, agent: 'chrome sweep' });
    expect(() => writer('restore probe', { why: 'PROD_WRITE=1' })).toThrow(/chrome sweep/);
    // The refused writer leaves no lock behind.
    expect(existsSync(join(dir, 'LOCK'))).toBe(false);
    look.release();
    writer('restore probe', { why: 'PROD_WRITE=1' }).release();
  });

  it('ignores a LOOK=1 run whose process is gone', () => {
    mkdirSync(join(dir, 'readers'));
    const pid = deadPid();
    writeFileSync(join(dir, 'readers', `${pid}.json`), JSON.stringify({ pid, agent: 'gone' }));
    writer('journeys').release();
    expect(existsSync(join(dir, 'readers', `${pid}.json`))).toBe(false);
  });
});

describe('the write log', () => {
  it('gets a line for each write run, naming who, why, when and the command', () => {
    writer('run 1').release();
    writer('run 2', { why: 'PROD_WRITE=1', cmd: 'run e2e/zz_probe.spec.ts' }).release();
    const takes = readWritesLog(dir).filter((l) => l.event === 'take');
    expect(takes).toHaveLength(2);
    expect(takes[0]).toMatchObject({ agent: 'run 1', why: 'JOURNEYS_PROD=1', pid: process.pid });
    expect(takes[1]).toMatchObject({
      agent: 'run 2',
      why: 'PROD_WRITE=1',
      cmd: 'run e2e/zz_probe.spec.ts',
    });
    for (const t of takes) expect(Number.isNaN(Date.parse(String(t.at)))).toBe(false);
    // And when it let go.
    const frees = readWritesLog(dir).filter((l) => l.event === 'free');
    expect(frees.map((f) => f.agent)).toEqual(['run 1', 'run 2']);
  });
});

// ---- The copy's database, faked: its items, its page lines, and its change log. ----

const OWNER = 'copy-owner';
const item = (id: string, state: Partial<CopyItem> = {}): CopyItem => ({
  id,
  trashed: false,
  purged: false,
  ...state,
});
const line = (id: string, page: string, hash: string, live = true): CopyBlock => ({
  id,
  page,
  kind: 'text',
  hash,
  live,
});

/** A copy whose state tests change between a run's setup and its teardown. */
function fakeCopy(items: CopyItem[] = [], blocks: CopyBlock[] = []) {
  const copy = { seq: 100, items, blocks, changes: [] as CopyChange[], reads: 0 };
  const reader: CopyReader = {
    head: async () => {
      copy.reads++;
      return { owner: OWNER, seq: copy.seq, at: new Date().toISOString() };
    },
    contents: async () => structuredClone({ items: copy.items, blocks: copy.blocks }),
    changesSince: async (_owner, seq) => copy.changes.filter((c) => c.seq >= seq),
  };
  /** A change through the sync engine by a device that signed in at `since`. */
  const write = (entity: string, device: { id: string; since: Date; name?: string }) => {
    copy.changes.push({
      seq: copy.seq++,
      entity,
      op: 'upsert',
      id: randomUUID(),
      actor: `device:${device.id}`,
      at: new Date().toISOString(),
      device: {
        id: device.id,
        name: device.name ?? 'Firefox',
        platform: 'web',
        since: device.since.toISOString(),
      },
    });
  };
  return { copy, reader, write };
}

/** A directory holding the copy's sign-in, as make prod-copy leaves it. */
function withAccount() {
  writeFileSync(join(dir, 'account.txt'), '# copy\nprod-copy@test.local\nsecret\n');
}

const run = (env: Record<string, string>, reader: CopyReader, warn = (_: string) => {}) =>
  holdProdCopy({ env: { PROD_COPY_DIR: dir, ...env }, reader, warn });
const free = () => readWritesLog(dir).filter((l) => l.event === 'free');
const undeclared = () => readWritesLog(dir).filter((l) => l.event === 'undeclared');

describe('a write run loses nothing the copy held', () => {
  beforeEach(withAccount);

  it('fails a write run that purged an item the copy held, and logs the id', async () => {
    const { copy, reader } = fakeCopy([item('closet'), item('kept')]);
    const teardown = await run({ PROD_WRITE: '1', PROD_AGENT: 'restore probe' }, reader);
    copy.items = [item('closet', { trashed: true, purged: true }), item('kept')];
    await expect(teardown()).rejects.toThrow(/purged or removed 1 item the prod copy held \(closet\)/);
    expect(existsSync(join(dir, 'LOCK'))).toBe(false);
    expect(free()[0]).toMatchObject({ agent: 'restore probe', lost: ['closet'] });
  });

  it('counts a held item that is gone outright, not only one marked purged', async () => {
    const { copy, reader } = fakeCopy([item('closet'), item('kept')]);
    const teardown = await run({ PROD_WRITE: '1' }, reader);
    copy.items = [item('kept')];
    await expect(teardown()).rejects.toThrow(/closet/);
    expect(free()[0]).toMatchObject({ lost: ['closet'] });
  });

  it('lets a run purge what it made, and logs what it made and left', async () => {
    const { copy, reader } = fakeCopy([item('kept'), item('old', { purged: true })]);
    const teardown = await run({ JOURNEYS_PROD: '1' }, reader);
    copy.items = [
      item('kept'),
      item('old', { purged: true }),
      item('made-and-purged', { trashed: true, purged: true }),
      item('made-and-trashed', { trashed: true }),
    ];
    await teardown();
    expect(free()[0]).toMatchObject({ lost: [], purgedOwn: 1, left: ['made-and-trashed'] });
  });

  it('logs a held item left in Trash, without failing: Trash can be undone', async () => {
    const { copy, reader } = fakeCopy([item('garage')]);
    const teardown = await run({ PROD_WRITE: '1' }, reader);
    copy.items = [item('garage', { trashed: true })];
    await teardown();
    expect(free()[0]).toMatchObject({ lost: [], trashed: ['garage'] });
  });

  it('fails a run that deleted a page line whose text is nowhere on the copy any more', async () => {
    // Journey 6 on 2026-12-01: "Move into notebook" deleted nine lines of a page, and the run
    // stopped before its ⌘Z; the app cannot bring a deleted line back.
    const { copy, reader } = fakeCopy([], [line('l1', 'closet-page', 'h1'), line('l2', 'closet-page', 'h2')]);
    const teardown = await run({ JOURNEYS_PROD: '1' }, reader);
    copy.blocks = [line('l1', 'closet-page', 'h1', false), line('l2', 'closet-page', 'h2')];
    await expect(teardown()).rejects.toThrow(/deleted 1 page line/);
    expect(free()[0]).toMatchObject({ lostLines: [{ id: 'l1', page: 'closet-page' }] });
  });

  it('does not count a line that came back under a new id, on its page or another', async () => {
    const { copy, reader } = fakeCopy([], [line('l1', 'p', 'h1'), line('l2', 'p', 'h2')]);
    const teardown = await run({ JOURNEYS_PROD: '1' }, reader);
    copy.blocks = [
      line('l1', 'p', 'h1', false),
      line('l2', 'p', 'h2', false),
      line('l1-again', 'p', 'h1'),
      line('l2-moved', 'notebook', 'h2'),
    ];
    await teardown();
    expect(free()[0]).toMatchObject({ lostLines: [] });
  });

  it('counts each copy of a repeated line: another empty line does not cover a deleted one', async () => {
    const { copy, reader } = fakeCopy([], [line('e1', 'p', 'empty'), line('e2', 'p', 'empty')]);
    const teardown = await run({ JOURNEYS_PROD: '1' }, reader);
    copy.blocks = [line('e1', 'p', 'empty', false), line('e2', 'p', 'empty')];
    await expect(teardown()).rejects.toThrow(/page line/);
  });

  it('says so on a line of its own that a filter for × keeps, before vitest prints "passed"', async () => {
    const said: string[] = [];
    const { copy, reader } = fakeCopy([item('closet')]);
    const teardown = await run({ PROD_WRITE: '1' }, reader, (l) => said.push(l));
    copy.items = [];
    await expect(teardown()).rejects.toThrow();
    const filtered = said.filter((l) => /✓|×|Test Files|Tests {2}|Duration/.test(l));
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatch(/^ × .*prod copy.*closet/);
  });

  it('releases the lock when the copy cannot be read at the start', async () => {
    const reader: CopyReader = {
      head: async () => {
        throw new Error('psql: connection refused');
      },
      contents: async () => ({ items: [], blocks: [] }),
      changesSince: async () => [],
    };
    await expect(run({ PROD_WRITE: '1' }, reader)).rejects.toThrow(/connection refused/);
    expect(existsSync(join(dir, 'LOCK'))).toBe(false);
  });
});

describe('a run that declared no write leaves the copy as it found it', () => {
  beforeEach(withAccount);
  const old = () => new Date(Date.now() - 3_600_000);

  it('fails a LOOK=1 run when the copy changed while it looked, and logs which device', async () => {
    // P1: the sweep was looking when the restore spec wrote.
    const { reader, write } = fakeCopy();
    const teardown = await run({ LOOK: '1', PROD_AGENT: 'chrome sweep' }, reader);
    write('page_blocks', { id: 'restore-device', since: old(), name: 'Journeys restore' });
    await expect(teardown()).rejects.toThrow(/changed while this run looked.*Journeys restore/s);
    expect(undeclared()[0]).toMatchObject({
      during: { agent: 'chrome sweep', why: 'LOOK=1' },
      writers: [{ device: 'restore-device', name: 'Journeys restore', changes: 1, entities: ['page_blocks'] }],
    });
    expect(existsSync(join(dir, 'readers', `${process.pid}.json`))).toBe(false);
  });

  it('lets a LOOK=1 run sign in: its device row is not a change to the library', async () => {
    const { reader, write } = fakeCopy();
    const teardown = await run({ LOOK: '1' }, reader);
    write('devices', { id: 'look-device', since: new Date() });
    await teardown();
    expect(undeclared()).toEqual([]);
  });

  it('fails an undeclared run whose own new device wrote the copy (the restore spec of P1)', async () => {
    const { reader, write } = fakeCopy();
    const teardown = await run({ PROD_AGENT: 'r2-harness' }, reader);
    write('items', { id: 'new-device', since: new Date(), name: 'Journeys restore' });
    write('page_blocks', { id: 'new-device', since: new Date(), name: 'Journeys restore' });
    await expect(teardown()).rejects.toThrow(/wrote the prod copy without declaring.*PROD_WRITE=1/s);
    expect(undeclared()[0]).toMatchObject({
      likely: 'this run',
      during: { agent: 'r2-harness' },
      writers: [{ device: 'new-device', changes: 2, entities: ['items', 'page_blocks'] }],
    });
  });

  it('logs, without failing, an undeclared write by a device older than the run', async () => {
    const { reader, write } = fakeCopy();
    const teardown = await run({}, reader);
    write('page_blocks', { id: 'someone-elses-browser', since: old() });
    await teardown();
    expect(undeclared()[0]).toMatchObject({ likely: 'unknown', writers: [{ device: 'someone-elses-browser' }] });
  });

  it('leaves to a declared writer the changes made while it held the lock', async () => {
    const { reader, write } = fakeCopy();
    const teardown = await run({}, reader);
    const journeys = writer('journeys');
    write('page_blocks', { id: 'journeys-device', since: new Date() });
    journeys.release();
    await teardown();
    expect(undeclared()).toEqual([]);
  });

  it('records at the next run a write made between runs, by a script or by hand', async () => {
    const { reader, write } = fakeCopy();
    await (await run({}, reader))();
    write('items', { id: 'walk-script', since: old() });
    await (await run({}, reader))();
    expect(undeclared()).toHaveLength(1);
    expect(undeclared()[0]).toMatchObject({ found: 'at the start', writers: [{ device: 'walk-script' }] });
    // make prod-copy replaces the copy, change log and all: the record starts afresh.
    write('items', { id: 'restored-from-hosted', since: old() });
    forgetSeen(dir);
    await (await run({}, reader))();
    expect(undeclared()).toHaveLength(1);
  });

  it('does nothing without the copy: no sign-in in the directory, or no copy in the stack', async () => {
    rmSync(join(dir, 'account.txt'));
    const { copy, reader } = fakeCopy();
    await (await run({}, reader))();
    expect(copy.reads).toBe(0);
    withAccount();
    const empty: CopyReader = { ...reader, head: async () => null };
    await (await run({ PROD_WRITE: '1' }, empty))();
    expect(free()[0]).not.toHaveProperty('lost');
  });

  it('does not fail a seed run when the stack is down; says why it skipped', async () => {
    const said: string[] = [];
    const down: CopyReader = {
      head: async () => {
        throw new Error('psql: connection refused');
      },
      contents: async () => ({ items: [], blocks: [] }),
      changesSince: async () => [],
    };
    await (await run({}, down, (l) => said.push(l)))();
    expect(said.join('\n')).toMatch(/connection refused/);
  });
});

describe('global_setup.ts', () => {
  beforeEach(withAccount);
  const envOf = (vars: Record<string, string | undefined>) => {
    const keys = ['JOURNEYS_PROD', 'PROD_WRITE', 'LOOK', 'SEED', 'PROD_AGENT', 'PROD_COPY_DIR', 'SKIP_BUILD'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, { PROD_COPY_DIR: dir, SKIP_BUILD: '1', ...vars });
    return () => {
      for (const k of keys) delete process.env[k];
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    };
  };

  it('takes the lock for a write run, checks the copy at the end, and lets go', async () => {
    const { copy, reader } = fakeCopy([item('closet')]);
    wiring.reader = reader;
    const restore = envOf({ PROD_WRITE: '1', PROD_AGENT: 'wiring' });
    try {
      const { default: setup } = await import('../e2e/global_setup');
      const teardown = await setup();
      expect(JSON.parse(readFileSync(join(dir, 'LOCK'), 'utf8')).agent).toBe('wiring');
      copy.items = [];
      await expect(teardown()).rejects.toThrow(/closet/);
      expect(existsSync(join(dir, 'LOCK'))).toBe(false);
    } finally {
      restore();
    }
  });

  it('fails a run that declared nothing and wrote the copy', async () => {
    const { reader, write } = fakeCopy();
    wiring.reader = reader;
    const restore = envOf({});
    try {
      const { default: setup } = await import('../e2e/global_setup');
      const teardown = await setup();
      write('page_blocks', { id: 'scratch-spec', since: new Date() });
      await expect(teardown()).rejects.toThrow(/without declaring/);
    } finally {
      restore();
    }
  });
});

describe('who may read the copy', () => {
  it('reads the mode from the env', () => {
    expect(prodMode({ JOURNEYS_PROD: '1' })).toEqual({ kind: 'write', why: 'JOURNEYS_PROD=1' });
    expect(prodMode({ PROD_WRITE: '1' })).toEqual({ kind: 'write', why: 'PROD_WRITE=1' });
    expect(prodMode({ LOOK: '1' })).toEqual({ kind: 'look', why: 'LOOK=1' });
    expect(prodMode({ LOOK: '1', JOURNEYS_PROD: '1' })).toEqual({
      kind: 'write',
      why: 'JOURNEYS_PROD=1',
    });
    expect(prodMode({})).toEqual({ kind: 'none' });
    expect(prodMode({ JOURNEYS_PROD: '0', LOOK: '' })).toEqual({ kind: 'none' });
  });

  it('hands the sign-in only to a run that declared itself and holds its place', () => {
    writeFileSync(join(dir, 'account.txt'), '# copy\nprod-copy@test.local\nsecret\n');
    expect(() => prodAccount({ PROD_COPY_DIR: dir })).toThrow(/LOOK=1|PROD_WRITE=1/);
    // Declared, but no LOOK=1 place taken for this process (a spec run outside the e2e config).
    expect(() => prodAccount({ PROD_COPY_DIR: dir, LOOK: '1' })).toThrow(/LOOK=1/);
    const look = registerLook({ dir, agent: 'sweep' });
    expect(prodAccount({ PROD_COPY_DIR: dir, LOOK: '1' })).toEqual({
      email: 'prod-copy@test.local',
      password: 'secret',
    });
    look.release();
    const lock = writer('journeys');
    expect(prodAccount({ PROD_COPY_DIR: dir, JOURNEYS_PROD: '1' }).email).toBe(
      'prod-copy@test.local',
    );
    lock.release();
    expect(() => prodAccount({ PROD_COPY_DIR: dir, JOURNEYS_PROD: '1' })).toThrow(/lock/);
  });

  it('only prod_lock.ts reads the sign-in file: the rest asks prodAccount()', () => {
    // P1's restore spec and walk script each read .prod-copy/account.txt themselves, so neither
    // took the lock or a LOOK=1 place. Files git ignores (web/e2e/zz_* scratch) are not checked:
    // the run-time check above catches those.
    const allowed = new Set([
      'web/e2e/prod_lock.ts',
      'tools/prod_copy.mjs', // writes it
      'web/src/e2e_prod_lock.test.ts', // fakes in temporary directories
    ]);
    // Still to move to prodAccount() (owner a1-page, 2026-12-01). Remove each once it has.
    const pending = new Set(['web/e2e/web_journeys.spec.ts']);
    const files = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'web', 'tools', 'extension', 'apple', 'supabase/functions'],
      { cwd: REPO, encoding: 'utf8' },
    )
      .split('\n')
      .filter((f) => /\.(ts|tsx|mts|js|mjs|cjs|py|sh|swift)$/.test(f) && existsSync(join(REPO, f)));
    const readers = files.filter((f) =>
      /(?<![\w-])account\.txt/.test(readFileSync(join(REPO, f), 'utf8')),
    );
    expect(readers.filter((f) => !allowed.has(f) && !pending.has(f))).toEqual([]);
    for (const f of pending) expect(readers, `${f} no longer reads it: drop it from pending`).toContain(f);
  });
});

describe('a process outside vitest declares itself', () => {
  it('node web/e2e/prod_lock.ts write -- <command> holds the lock while the command runs', async () => {
    const cli = spawn(
      process.execPath,
      [
        LOCK_MODULE,
        'write',
        '--agent',
        'walk script',
        '--',
        process.execPath,
        '-e',
        'console.log(JSON.stringify([process.env.PROD_WRITE, process.env.PROD_AGENT])); process.stdin.resume(); process.stdin.on("end", () => process.exit(3));',
      ],
      { env: { ...process.env, PROD_COPY_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const done = output(cli);
    const first = await new Promise<string>((resolve) => cli.stdout!.once('data', (d) => resolve(String(d))));
    expect(JSON.parse(first)).toEqual(['1', 'walk script']);
    expect(() => registerLook({ dir, agent: 'sweep' })).toThrow(/walk script/);
    cli.stdin!.end();
    const { code } = await done;
    expect(code).toBe(3);
    expect(existsSync(join(dir, 'LOCK'))).toBe(false);
    const lines = readWritesLog(dir);
    expect(lines.map((l) => l.event)).toEqual(['take', 'free']);
    expect(String(lines[0].cmd)).toContain(process.execPath);
  });
});

describe('make prod-copy', () => {
  /** A copy of the script and the lock module in a tree with no .env.local. */
  function scriptTree() {
    const root = mkdtempSync(join(tmpdir(), 'saver-prod-copy-'));
    mkdirSync(join(root, 'tools'));
    mkdirSync(join(root, 'web/e2e'), { recursive: true });
    cpSync(join(REPO, 'tools/prod_copy.mjs'), join(root, 'tools/prod_copy.mjs'));
    cpSync(LOCK_MODULE, join(root, 'web/e2e/prod_lock.ts'));
    cpSync(join(WEB, 'package.json'), join(root, 'web/package.json'));
    return root;
  }
  const runScript = (root: string, nodeFlags: string[] = []) =>
    output(
      spawn(process.execPath, [...nodeFlags, join(root, 'tools/prod_copy.mjs'), '--no-dump'], {
        env: { ...process.env, PROD_COPY_DIR: dir, PROD_AGENT: 'prod-copy test' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );

  it('takes the lock before it reads anything, and lets go when it stops', async () => {
    // Past the lock, the script stops at once on the missing .env.local, so it can reach neither
    // project.
    const root = scriptTree();
    try {
      const lock = writer('journeys A');
      const refused = await runScript(root);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toMatch(/journeys A/);
      expect(refused.err).not.toMatch(/\.env\.local/);
      lock.release();
      const stopped = await runScript(root);
      expect(stopped.err).toMatch(/\.env\.local/);
      // It took the lock, and let go when it stopped.
      expect(existsSync(join(dir, 'LOCK'))).toBe(false);
      const mine = readWritesLog(dir).filter((l) => l.agent === 'prod-copy test');
      expect(mine.map((l) => l.event)).toEqual(['take', 'free']);
      expect(mine[0].why).toBe('make prod-copy');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs on a Node that does not strip types by default (22.13 to 22.17)', async () => {
    const root = scriptTree();
    try {
      const stopped = await runScript(root, ['--no-experimental-strip-types']);
      expect(stopped.err).not.toMatch(/ERR_UNKNOWN_FILE_EXTENSION/);
      expect(stopped.err).toMatch(/\.env\.local/);
      expect(readWritesLog(dir).map((l) => l.event)).toEqual(['take', 'free']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---- The real reader: psql on the local stack, a throwaway user standing in for the copy. ----

const hasPsql = spawnSync('psql', ['--version']).status === 0;

describe.skipIf(!hasPsql)('the copy reader on the local stack', () => {
  it('reads every item past PostgREST’s 1000 rows, and which device changed what', async () => {
    const { TestStack } = await import('@saver/extension/sync/testing/stack');
    const { SimDevice } = await import('@saver/extension/sync/testing/runner');
    const { uuid7 } = await import('@saver/extension/sync/hlc');
    const stack = new TestStack();
    const user = await stack.createUser('prod-lock-reader');
    try {
      writeFileSync(join(dir, 'account.txt'), `# test\n${user.email}\n${user.password}\n`);
      const reader = copyReader(dir);
      const db = (await import('../e2e/prod_lock')).copyDbUrl();
      execFileSync('psql', [db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
        `insert into public.items (id, user_id, seq, type, captured_by)
         select gen_random_uuid(), '${user.id}', g, 'note', 'import' from generate_series(1, 1100) g`]);
      const head = await reader.head();
      expect(head?.owner).toBe(user.id);
      const before = await reader.contents(user.id);
      expect(before.items).toHaveLength(1100);

      const device = new SimDevice(stack, 'reader test', 'mac');
      const account = await device.install.signInWithPassword(user.email, user.password);
      const id = uuid7();
      await account.write('items', id, { type: 'note', title: 'made by the device' });
      await account.sync();
      await account.purge(id);
      await account.sync();
      const changes = await reader.changesSince(user.id, head!.seq);
      // The write, then the purge: an item's purge is logged as an upsert of its tombstone.
      const mine = changes.filter((c) => c.id === id);
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine[0].actor).toMatch(/^device:/);
      expect(mine[0].device).toMatchObject({ name: 'reader test', platform: 'mac' });
      expect(Date.parse(mine[0].device!.since)).toBeGreaterThan(Date.parse(head!.at) - 60_000);
      const after = await reader.contents(user.id);
      expect(after.items.find((i) => i.id === id)).toMatchObject({ purged: true });
    } finally {
      await stack.deleteUser(user.id);
    }
  }, 60_000);
});

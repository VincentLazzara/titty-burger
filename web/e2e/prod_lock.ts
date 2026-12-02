// One writer at a time on the prod copy (p1-prodcopy, 2026-12-01). Test code only.
//
// The prod copy (`make prod-copy`) is one database that several agents read and write at once. On
// 2026-12-01 a scratch restore spec wrote it at 07:20:49, 07:23:50 and 08:00:46 UTC, the first two
// while a read-only sweep was walking it: two notebook rows went, three notes were purged, nine
// lines were written again. Nothing said which process it was. Now:
//
// - a run that writes the copy (JOURNEYS_PROD=1, a probe that declares PROD_WRITE=1, `make
//   prod-copy`) takes .prod-copy/LOCK, holding its pid, agent label and start time, and is refused
//   while another writer holds it or a LOOK=1 run is looking;
// - a LOOK=1 run takes a place in .prod-copy/readers/ and is refused while a writer holds the lock;
// - a lock or place whose process is gone (or whose pid a later process got) is stale: the next run
//   takes it over;
// - every write run appends to .prod-copy/writes.log when it takes the lock and when it lets go;
// - holdProdCopy (e2e/global_setup.ts, and the command line below) reads the copy's database at the
//   start and the end of every run, declared or not, while the copy exists:
//   - a write run fails if it purged or removed an item the copy held, or deleted a page line whose
//     text is now nowhere on the copy; it logs what it made and left, and what it moved to Trash;
//   - a LOOK=1 run fails if the library changed while it looked;
//   - a run that declared nothing fails if a device that signed in during it wrote the library
//     (P1's restore spec); a write by an older device is logged as undeclared;
//   - a write made between runs (a script, a hand edit in `make web-local`) is logged as undeclared
//     by the next run.
//   Its device rows (signing in) are not a change to the library. The change log names the device
//   behind each change, so writes.log says which device wrote, and when it signed in.
// - a process outside vitest declares itself on the command line:
//     node web/e2e/prod_lock.ts look  [--agent NAME] -- <command…>
//     node web/e2e/prod_lock.ts write [--agent NAME] -- <command…>
//   It holds the place or the lock while the command runs, checks the copy as above, and exits
//   with the command's code (1 if the check failed).
//
//   PROD_COPY_DIR     the copy's directory: its sign-in, LOCK, readers/, writes.log and seen.json
//                     (default .prod-copy at the repository root); tests use a temporary one
//   PROD_AGENT        the label the lock and the log carry (default E2E_OUT's folder name, else
//                     the user name)
//   PROD_COPY_DB_URL  the local database (default: `supabase status`'s DB_URL); read only
//
// Node imports this file as it is (tools/prod_copy.mjs, type stripping): only erasable TypeScript
// here, and only node: imports.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Env = Record<string, string | undefined>;

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Who holds the lock or a LOOK=1 place. */
export interface Holder {
  pid: number;
  agent: string;
  why: string;
  started: string;
  cmd?: string;
  /** Tells this holder's lock apart from a later one under the same pid. */
  token?: string;
}

export type ProdMode =
  { kind: 'write'; why: string } | { kind: 'look'; why: string } | { kind: 'none' };

/** What a run declared: a write, a look, or neither (the seed). A write wins over a look. */
export function prodMode(env: Env): ProdMode {
  if (env.JOURNEYS_PROD === '1') return { kind: 'write', why: 'JOURNEYS_PROD=1' };
  if (env.PROD_WRITE === '1') return { kind: 'write', why: 'PROD_WRITE=1' };
  // vitest.e2e.config.ts reads LOOK the same way: any value but empty.
  if (env.LOOK) return { kind: 'look', why: 'LOOK=1' };
  return { kind: 'none' };
}

export function copyDir(env: Env = process.env): string {
  return env.PROD_COPY_DIR || join(REPO_ROOT, '.prod-copy');
}

export function agentLabel(env: Env = process.env): string {
  return env.PROD_AGENT || (env.E2E_OUT ? basename(env.E2E_OUT) : '') || userInfo().username;
}

/** The copy is busy: another writer holds the lock, or a LOOK=1 run is looking. */
export class ProdCopyBusy extends Error {
  holders: Holder[];
  constructor(message: string, holders: Holder[]) {
    super(message);
    this.name = 'ProdCopyBusy';
    this.holders = holders;
  }
}

const who = (h: Holder) =>
  `${h.why} by ${h.agent} (pid ${h.pid}) since ${h.started}${h.cmd ? `: ${h.cmd}` : ''}`;

/** A holder as the log shows it: without its token. */
function shown(h: Holder): Holder {
  const copy = { ...h };
  delete copy.token;
  return copy;
}

/** A process that still runs (EPERM: it runs, as another user). */
function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** When a process started, to the second (`ps`), or null if `ps` can't say. */
function processStart(pid: number): number | null {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const at = Date.parse(out);
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

/**
 * The holder's process still runs: its pid is alive, and the process with that pid did not start
 * after the holder took its place (then the pid was given to a later process).
 */
function holding(h: Holder): boolean {
  if (!alive(h.pid)) return false;
  const since = Date.parse(h.started);
  if (Number.isNaN(since)) return true;
  const began = processStart(h.pid);
  return began === null || began <= since;
}

function readRaw(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

function parse(raw: string | null): Holder | null {
  if (raw === null) return null;
  try {
    const h = JSON.parse(raw) as Holder;
    return typeof h === 'object' && h !== null && typeof h.pid === 'number' ? h : null;
  } catch {
    return null;
  }
}

/** Creates `file` with `content` whole, or returns false if it exists (a link is atomic). */
function create(file: string, content: string): boolean {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content);
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    unlinkSync(tmp);
  }
}

const DAY_MS = 86_400_000;

/**
 * Removes the stale lock whose content was `seen`, if no other run has removed it yet. Several
 * runs may find the same lock stale: each first creates a marker named after that lock (its
 * token), and only the one that creates it may remove the lock. So a run that read the lock late
 * never touches a lock another run took since. Markers older than a day are cleared. Exported for
 * the tests.
 */
export function breakStale(lock: string, seen: string): void {
  const id = parse(seen)?.token ?? createHash('sha256').update(seen).digest('hex').slice(0, 32);
  const marker = `${lock}.broken.${id.replace(/[^\w-]/g, '')}`;
  if (!create(marker, `${process.pid}\n`)) return;
  // Only this run removes this lock, and its process is gone: what is there is still `seen`.
  if (readRaw(lock) === seen) {
    try {
      unlinkSync(lock);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  const dir = join(lock, '..');
  const prefix = `${basename(lock)}.broken.`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    try {
      if (Date.now() - statSync(join(dir, name)).mtimeMs > DAY_MS) unlinkSync(join(dir, name));
    } catch {
      // Cleared by another run.
    }
  }
}

/** The LOOK=1 runs still looking; the places of runs that are gone are removed. */
function liveReaders(dir: string): Holder[] {
  const readers = join(dir, 'readers');
  if (!existsSync(readers)) return [];
  const live: Holder[] = [];
  for (const name of readdirSync(readers)) {
    if (!name.endsWith('.json')) continue;
    const file = join(readers, name);
    const h = parse(readRaw(file));
    if (h && holding(h)) live.push(h);
    else {
      try {
        unlinkSync(file);
      } catch {
        // Removed by another run.
      }
    }
  }
  return live;
}

/** The writer holding the lock, if its process still runs. */
function liveWriter(dir: string): Holder | null {
  const h = parse(readRaw(join(dir, 'LOCK')));
  return h && holding(h) ? h : null;
}

/** One line of .prod-copy/writes.log. */
export type LogLine = Record<string, unknown> & {
  at: string;
  event: 'take' | 'free' | 'undeclared';
};

function log(dir: string, line: Omit<LogLine, 'at'>, now: Date): void {
  appendFileSync(
    join(dir, 'writes.log'),
    `${JSON.stringify({ at: now.toISOString(), ...line })}\n`,
  );
}

export function readWritesLog(dir: string): LogLine[] {
  const raw = readRaw(join(dir, 'writes.log')) ?? '';
  const lines: LogLine[] = [];
  for (const l of raw.split('\n')) {
    if (!l) continue;
    try {
      lines.push(JSON.parse(l) as LogLine);
    } catch {
      // A line cut short (a run killed mid-write): skipped.
    }
  }
  return lines;
}

export interface WriteLock {
  holder: Holder;
  /** The stale holder this run replaced, if any. */
  tookOver: Holder | null;
  /** Lets go of the lock if it is still this run's, and logs it with `result` (holdProdCopy's). */
  release(result?: Record<string, unknown>): void;
}

/**
 * Takes the prod copy's lock for a run that writes it, or throws ProdCopyBusy naming who has the
 * copy: another live writer, or a LOOK=1 run that is looking.
 */
export function takeWriteLock(opts: {
  dir?: string;
  agent: string;
  why: string;
  cmd?: string;
  pid?: number;
  now?: () => Date;
}): WriteLock {
  const dir = opts.dir ?? copyDir();
  const now = opts.now ?? (() => new Date());
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'LOCK');
  const holder: Holder = {
    pid: opts.pid ?? process.pid,
    agent: opts.agent,
    why: opts.why,
    started: now().toISOString(),
    ...(opts.cmd ? { cmd: opts.cmd } : {}),
    token: randomUUID(),
  };
  const content = `${JSON.stringify(holder, null, 2)}\n`;
  let tookOver: Holder | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (create(lock, content)) {
      // Taken. A LOOK=1 run that started first keeps the copy: a reader takes its place and then
      // checks the lock, a writer the other way round, so one of the two always sees the other.
      const readers = liveReaders(dir);
      if (readers.length > 0) {
        if (readRaw(lock) === content) unlinkSync(lock);
        throw new ProdCopyBusy(
          `The prod copy is being looked at: ${readers.map(who).join('; ')}. ` +
            `A write now would change it under that run. Try again when it ends.`,
          readers,
        );
      }
      log(dir, { event: 'take', ...shown(holder), ...(tookOver ? { tookOver } : {}) }, now());
      let released = false;
      const release: WriteLock['release'] = (result = {}) => {
        if (released) return;
        released = true;
        process.removeListener('exit', onExit);
        if (parse(readRaw(lock))?.token === holder.token) unlinkSync(lock);
        const started = Date.parse(holder.started);
        log(
          dir,
          {
            event: 'free',
            pid: holder.pid,
            agent: holder.agent,
            why: holder.why,
            seconds: Math.round((now().getTime() - started) / 1000),
            ...result,
          },
          now(),
        );
      };
      // The run stops without its teardown (an uncaught error): let go on the way out.
      const onExit = () => release({ error: 'exited without letting go' });
      process.once('exit', onExit);
      return { holder, tookOver, release };
    }
    const raw = readRaw(lock);
    if (raw === null) continue;
    const held = parse(raw);
    if (held && holding(held)) {
      throw new ProdCopyBusy(
        `The prod copy is busy: ${who(held)}. Run again when it ends. If that process is ` +
          `gone, the next run takes the lock over.`,
        [held],
      );
    }
    // Its process is gone (or the file is not a lock): stale.
    tookOver = held
      ? shown(held)
      : { pid: 0, agent: 'unknown', why: raw.slice(0, 80), started: '' };
    breakStale(lock, raw);
  }
  throw new Error(`Could not take ${lock}: it kept changing under this run.`);
}

/**
 * Takes a LOOK=1 place: refused while a writer holds the lock, so a look never sees the copy
 * change under it.
 */
export function registerLook(opts: {
  dir?: string;
  agent: string;
  cmd?: string;
  pid?: number;
  now?: () => Date;
}): { holder: Holder; release(): void } {
  const dir = opts.dir ?? copyDir();
  const now = opts.now ?? (() => new Date());
  const readers = join(dir, 'readers');
  mkdirSync(readers, { recursive: true });
  const holder: Holder = {
    pid: opts.pid ?? process.pid,
    agent: opts.agent,
    why: 'LOOK=1',
    started: now().toISOString(),
    ...(opts.cmd ? { cmd: opts.cmd } : {}),
    token: randomUUID(),
  };
  const file = join(readers, `${holder.pid}.json`);
  writeFileSync(file, `${JSON.stringify(holder, null, 2)}\n`);
  const release = () => {
    process.removeListener('exit', release);
    if (parse(readRaw(file))?.token === holder.token) unlinkSync(file);
  };
  const writer = liveWriter(dir);
  if (writer) {
    release();
    throw new ProdCopyBusy(
      `The prod copy is being written: ${who(writer)}. Run LOOK=1 again when it ends.`,
      [writer],
    );
  }
  process.once('exit', release);
  return { holder, release };
}

/** The copy's sign-in from account.txt (tools/prod_copy.mjs writes it). */
export function readAccount(dir: string = copyDir()): { email: string; password: string } | null {
  const raw = readRaw(join(dir, 'account.txt'));
  if (raw === null) return null;
  const [email, password] = raw.split('\n').filter((l) => l && !l.startsWith('#'));
  return { email, password };
}

/**
 * The copy's sign-in, for a run that declared itself (LOOK=1, JOURNEYS_PROD=1, PROD_WRITE=1) and
 * holds its place: the lock for a write, a LOOK=1 place for a look, taken by this process or the
 * process that started it (e2e/global_setup.ts's vitest, or the command line below). A spec reads
 * the account through this, so a probe that forgot to declare itself stops here.
 */
export function prodAccount(env: Env = process.env): { email: string; password: string } {
  const dir = copyDir(env);
  const mode = prodMode(env);
  const mine = (h: Holder | null) =>
    h !== null && (h.pid === process.pid || h.pid === process.ppid);
  if (mode.kind === 'none') {
    throw new Error(
      'This run reads the prod copy but declared nothing: LOOK=1 to look, PROD_WRITE=1 (or ' +
        'JOURNEYS_PROD=1) to write.',
    );
  }
  if (mode.kind === 'write' && !mine(parse(readRaw(join(dir, 'LOCK'))))) {
    throw new Error(`${mode.why}, but this run does not hold the prod copy's lock (${dir}/LOCK).`);
  }
  if (mode.kind === 'look') {
    const readers = join(dir, 'readers');
    const places = [process.pid, process.ppid].map((pid) =>
      parse(readRaw(join(readers, `${pid}.json`))),
    );
    if (!places.some(mine)) {
      throw new Error(
        `LOOK=1, but this run took no LOOK=1 place (${readers}): run it with the e2e config.`,
      );
    }
  }
  const account = readAccount(dir);
  if (!account) throw new Error(`No prod copy sign-in in ${dir}/account.txt: run make prod-copy.`);
  return account;
}

// ---- The copy as its database holds it (read only). ----

/** The copy's owner and its next change number (sync_counters.next_seq), at the database's now. */
export interface CopyHead {
  owner: string;
  seq: number;
  at: string;
}
export interface CopyItem {
  id: string;
  trashed: boolean;
  purged: boolean;
}
/** A page block; `hash` is its props' md5, so a line written again under a new id matches. */
export interface CopyBlock {
  id: string;
  page: string;
  kind: string;
  hash: string;
  live: boolean;
}
export interface CopyContents {
  items: CopyItem[];
  blocks: CopyBlock[];
}
/** One change_log row, with the device behind it (a `device:` actor). */
export interface CopyChange {
  seq: number;
  entity: string;
  op: string;
  id: string;
  actor: string;
  at: string;
  device?: { id: string; name: string | null; platform: string | null; since: string } | null;
}
export interface CopyReader {
  /** Null when the local stack has no copy (no user with the sign-in's email). */
  head(): Promise<CopyHead | null>;
  contents(owner: string): Promise<CopyContents>;
  changesSince(owner: string, seq: number): Promise<CopyChange[]>;
}

let dbUrl: string | undefined;

/** The local database's URL: PROD_COPY_DB_URL, else `supabase status`'s DB_URL. */
export function copyDbUrl(env: Env = process.env): string {
  if (env.PROD_COPY_DB_URL) return env.PROD_COPY_DB_URL;
  if (dbUrl) return dbUrl;
  const path = [env.PATH ?? '', join(homedir(), '.local/bin')].join(delimiter);
  const out = execFileSync('supabase', ['status', '-o', 'env'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PATH: path },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const m = /^DB_URL="?([^"\n]*)"?$/m.exec(out);
  if (!m) throw new Error('supabase status gave no DB_URL: is the local stack running?');
  dbUrl = m[1];
  return dbUrl;
}

const HEAD_SQL = `
select json_build_object('owner', u.id, 'at', now(), 'seq',
  coalesce((select c.next_seq from app_private.sync_counters c where c.user_id = u.id), 0))
from auth.users u where u.email = :'email' limit 1;`;

const CONTENTS_SQL = `
select json_build_object(
  'items', coalesce((select json_agg(json_build_array(i.id, i.deleted_at is not null,
    i.purged_at is not null)) from public.items i where i.user_id = :'owner'), '[]'::json),
  'blocks', coalesce((select json_agg(json_build_array(b.id, b.collection_id, b.kind,
    md5(coalesce(b.block_props::text, '')), b.deleted_at is null))
    from public.page_blocks b where b.user_id = :'owner'), '[]'::json));`;

const CHANGES_SQL = `
select coalesce(json_agg(json_build_object('seq', l.seq, 'entity', l.entity, 'op', l.op,
  'id', l.entity_id, 'actor', l.actor, 'at', l.at, 'device', case when d.id is null then null
  else json_build_object('id', d.id, 'name', d.name, 'platform', d.platform, 'since', d.created_at)
  end) order by l.seq), '[]'::json)
from app_private.change_log l
left join public.devices d on d.user_id = l.user_id and lower(l.actor) = 'device:' || d.id::text
where l.user_id = :'owner' and l.seq >= :'since'::bigint;`;

/**
 * Reads the copy with psql, in read-only transactions, as the database's owner: every row, where
 * PostgREST would stop at max_rows (1000). Its user is the one with account.txt's email.
 */
export function copyReader(dir: string = copyDir(), env: Env = process.env): CopyReader {
  const query = (sql: string, vars: Record<string, string>): unknown => {
    const args = [copyDbUrl(env), '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
    for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
    const out = execFileSync('psql', [...args, '-f', '-'], {
      input: sql,
      encoding: 'utf8',
      env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on' },
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    }).trim();
    return out ? JSON.parse(out) : null;
  };
  return {
    async head() {
      const account = readAccount(dir);
      return account ? (query(HEAD_SQL, { email: account.email }) as CopyHead | null) : null;
    },
    async contents(owner) {
      const r = query(CONTENTS_SQL, { owner }) as {
        items: [string, boolean, boolean][];
        blocks: [string, string, string, string, boolean][];
      };
      return {
        items: r.items.map(([id, trashed, purged]) => ({ id, trashed, purged })),
        blocks: r.blocks.map(([id, page, kind, hash, live]) => ({ id, page, kind, hash, live })),
      };
    },
    async changesSince(owner, seq) {
      return query(CHANGES_SQL, { owner, since: String(seq) }) as CopyChange[];
    },
  };
}

// ---- What a run changed. ----

/** What a write run did to the copy, between its first and its last read. */
export interface CopyLoss {
  /** Items the copy held, unpurged, that are purged or gone. */
  lost: string[];
  /** Page lines live at the start, deleted, whose kind and props no new live line has. */
  lostLines: { id: string; page: string }[];
  /** Items the copy held outside Trash that are in Trash now (it can be undone). */
  trashed: string[];
  /** Items the run made and purged. */
  purgedOwn: number;
  /** Items the run made and left, in the library or in Trash. */
  left: string[];
}

export function lossOnCopy(before: CopyContents, after: CopyContents): CopyLoss {
  const end = new Map(after.items.map((i) => [i.id, i]));
  const held = before.items.filter((i) => !i.purged);
  const lost = held.filter((i) => !end.get(i.id) || end.get(i.id)!.purged).map((i) => i.id);
  const trashed = held
    .filter((i) => {
      const e = end.get(i.id);
      return !i.trashed && e !== undefined && e.trashed && !e.purged;
    })
    .map((i) => i.id);
  const known = new Set(before.items.map((i) => i.id));
  const made = after.items.filter((i) => !known.has(i.id));
  // A deleted line is matched by a new live line with the same kind and props (⌘Z, a move), one
  // for one, so a second empty line does not cover a deleted one.
  const key = (b: CopyBlock) => `${b.kind} ${b.hash}`;
  const liveBefore = new Set(before.blocks.filter((b) => b.live).map((b) => b.id));
  const liveAfter = new Set(after.blocks.filter((b) => b.live).map((b) => b.id));
  const spare = new Map<string, number>();
  for (const b of after.blocks) {
    if (b.live && !liveBefore.has(b.id)) spare.set(key(b), (spare.get(key(b)) ?? 0) + 1);
  }
  const lostLines: CopyLoss['lostLines'] = [];
  for (const b of before.blocks) {
    if (!b.live || liveAfter.has(b.id)) continue;
    const n = spare.get(key(b)) ?? 0;
    if (n > 0) spare.set(key(b), n - 1);
    else lostLines.push({ id: b.id, page: b.page });
  }
  return {
    lost,
    lostLines,
    trashed,
    purgedOwn: made.filter((i) => i.purged).length,
    left: made.filter((i) => !i.purged).map((i) => i.id),
  };
}

/** A device that changed the library, as writes.log names it. */
export interface CopyWriter {
  device: string;
  name: string | null;
  platform: string | null;
  /** When it signed in (its devices row), if the row is there. */
  since: string | null;
  changes: number;
  entities: string[];
  first: string;
  last: string;
}

function writersOf(changes: CopyChange[]): CopyWriter[] {
  const by = new Map<string, CopyWriter>();
  for (const c of changes) {
    const w = by.get(c.actor) ?? {
      device: c.actor.slice('device:'.length),
      name: c.device?.name ?? null,
      platform: c.device?.platform ?? null,
      since: c.device?.since ?? null,
      changes: 0,
      entities: [],
      first: c.at,
      last: c.at,
    };
    w.changes++;
    if (!w.entities.includes(c.entity)) w.entities = [...w.entities, c.entity].sort();
    w.last = c.at;
    by.set(c.actor, w);
  }
  return [...by.values()];
}

/** The database's clock and the host's may differ by a little. */
const SLACK_MS = 5000;

/** When declared writers held the lock, from writes.log, give or take SLACK_MS. */
function declaredWindows(dir: string, now: Date): [number, number][] {
  const lines = readWritesLog(dir);
  const windows: [number, number][] = [];
  lines.forEach((l, i) => {
    if (l.event !== 'take') return;
    const end = lines
      .slice(i + 1)
      .find((f) => f.event === 'free' && f.pid === l.pid && f.agent === l.agent);
    windows.push([
      Date.parse(l.at) - SLACK_MS,
      (end ? Date.parse(end.at) : now.getTime()) + SLACK_MS,
    ]);
  });
  return windows;
}

/** Changes to the library by a client (not its device rows), outside declared writers' windows. */
function undeclaredOf(changes: CopyChange[], windows: [number, number][]): CopyChange[] {
  return changes.filter((c) => {
    if (!c.actor.startsWith('device:') || c.entity === 'devices') return false;
    const at = Date.parse(c.at);
    return !windows.some(([from, to]) => at >= from && at <= to);
  });
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const named = (writers: CopyWriter[]) =>
  writers
    .map(
      (w) =>
        `${plural(w.changes, 'change')} (${w.entities.join(', ')}) by ${w.name ?? 'a device'} ` +
        `(device ${w.device}${w.since ? `, signed in ${w.since}` : ''})`,
    )
    .join('; ');

// The last copy state a run saw, so the next one finds what changed in between.
const seenFile = (dir: string) => join(dir, 'seen.json');

function readSeen(dir: string): CopyHead | null {
  try {
    return JSON.parse(readRaw(seenFile(dir)) ?? 'null') as CopyHead | null;
  } catch {
    return null;
  }
}

function noteSeen(dir: string, head: CopyHead): void {
  const seen = readSeen(dir);
  if (seen && seen.owner === head.owner && seen.seq >= head.seq) return;
  const tmp = `${seenFile(dir)}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(head)}\n`);
  renameSync(tmp, seenFile(dir));
}

/** make prod-copy replaces the copy and its change log: what was seen before means nothing. */
export function forgetSeen(dir: string = copyDir()): void {
  try {
    unlinkSync(seenFile(dir));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

/**
 * Holds the prod copy for one run, as the run declared (prodMode), and checks the copy at its
 * start and its end (see the top of this file). Returns the teardown: it lets go, and throws if
 * the check failed, after a line that starts with " × " (a run's summary still says "passed"
 * above vitest's "error during close"). Without the copy (no account.txt in the directory, or no
 * such user in the stack) it only holds the lock or the place.
 */
export async function holdProdCopy(opts: {
  env?: Env;
  reader?: CopyReader;
  cmd?: string;
  warn?: (line: string) => void;
  now?: () => Date;
}): Promise<() => Promise<void>> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? (() => new Date());
  const warn = opts.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
  const mode = prodMode(env);
  const dir = copyDir(env);
  const agent = agentLabel(env);
  const lock =
    mode.kind === 'write' ? takeWriteLock({ dir, agent, why: mode.why, cmd: opts.cmd, now }) : null;
  const look = mode.kind === 'look' ? registerLook({ dir, agent, cmd: opts.cmd, now }) : null;
  let released = false;
  const letGo = (result?: Record<string, unknown>) => {
    if (released) return;
    released = true;
    lock?.release(result);
    look?.release();
  };
  // A declared run needs the copy read; a seed run goes on without it.
  const failed = (e: unknown) => {
    if (mode.kind !== 'none') {
      letGo({ error: String(e) });
      throw e;
    }
    warn(`The prod copy check is skipped: ${(e as Error).message}`);
  };
  const during = {
    agent,
    why: mode.kind === 'none' ? 'declared nothing' : mode.why,
    pid: process.pid,
    ...(opts.cmd ? { cmd: opts.cmd } : {}),
  };

  const reader = readAccount(dir) ? (opts.reader ?? copyReader(dir, env)) : null;
  let start: CopyHead | null = null;
  let before: CopyContents | null = null;
  if (reader) {
    try {
      start = await reader.head();
      if (start) {
        // What changed since the last run that read the copy, outside declared writers' windows.
        const seen = readSeen(dir);
        if (seen && seen.owner === start.owner && seen.seq < start.seq) {
          const head = start;
          const between = undeclaredOf(
            await reader.changesSince(head.owner, seen.seq),
            declaredWindows(dir, now()),
          ).filter((c) => c.seq < head.seq);
          if (between.length > 0) {
            const writers = writersOf(between);
            log(
              dir,
              { event: 'undeclared', found: 'at the start', since: seen.at, from: seen.seq, to: head.seq, writers },
              now(),
            );
            warn(`The prod copy changed since ${seen.at} with no run declared: ${named(writers)}.`);
          }
        }
        noteSeen(dir, start);
        if (lock) before = await reader.contents(start.owner);
      }
    } catch (e) {
      failed(e);
      start = null;
    }
  }

  return async () => {
    let failure: string | null = null;
    let result: Record<string, unknown> = {};
    if (reader && start) {
      try {
        const end = await reader.head();
        if (end && lock && before) {
          const loss = lossOnCopy(before, await reader.contents(start.owner));
          result = { ...loss };
          const parts: string[] = [];
          if (loss.lost.length > 0) {
            parts.push(
              `This run purged or removed ${plural(loss.lost.length, 'item')} the prod copy held ` +
                `(${loss.lost.join(', ')}). A purge can't be put back: on the copy, move to Trash.`,
            );
          }
          if (loss.lostLines.length > 0) {
            parts.push(
              `This run deleted ${plural(loss.lostLines.length, 'page line')} of the prod copy ` +
                `whose text is nowhere on it now (${loss.lostLines.map((l) => `${l.id} on page ${l.page}`).join(', ')}). ` +
                `The app can't bring a deleted line back.`,
            );
          }
          if (parts.length > 0) failure = parts.join(' ');
        } else if (end && !lock) {
          const changes = undeclaredOf(
            await reader.changesSince(start.owner, start.seq),
            look ? [] : declaredWindows(dir, now()),
          );
          if (changes.length > 0) {
            const writers = writersOf(changes);
            const begun = Date.parse(start.at) - SLACK_MS;
            // A run that declared nothing signs in with a new device if it writes the copy.
            const mine = look
              ? []
              : writers.filter((w) => w.since !== null && Date.parse(w.since) >= begun);
            log(
              dir,
              {
                event: 'undeclared',
                found: 'during',
                during,
                ...(look ? {} : { likely: mine.length > 0 ? 'this run' : 'unknown' }),
                from: start.seq,
                to: end.seq,
                writers,
              },
              now(),
            );
            if (look) {
              failure =
                `The prod copy changed while this run looked: ${named(writers)}. Nothing ` +
                `declared a write, so what this run saw may mix two states.`;
            } else if (mine.length > 0) {
              failure =
                `This run wrote the prod copy without declaring itself: ${named(mine)}, which ` +
                `signed in during the run. Declare PROD_WRITE=1 to write it, LOOK=1 to only look.`;
            } else {
              warn(`The prod copy changed during this run with no run declared: ${named(writers)}.`);
            }
          }
        }
        if (end) noteSeen(dir, end);
      } catch (e) {
        failed(e);
      }
    }
    letGo(lock ? result : undefined);
    if (failure) {
      warn(` × ${failure}`);
      throw new Error(failure);
    }
  };
}

// ---- The command line: a process outside vitest declares itself. ----

async function main(argv: string[]): Promise<number> {
  const [kind, ...rest] = argv;
  const cut = rest.indexOf('--');
  const flags = cut < 0 ? rest : rest.slice(0, cut);
  const command = cut < 0 ? [] : rest.slice(cut + 1);
  if ((kind !== 'look' && kind !== 'write') || command.length === 0) {
    process.stderr.write(
      'node web/e2e/prod_lock.ts look|write [--agent NAME] -- <command…>\n' +
        '  holds the prod copy for the command: a LOOK=1 place, or the lock to write it\n',
    );
    return 2;
  }
  const a = flags.indexOf('--agent');
  const env: Env = { ...process.env };
  delete env.JOURNEYS_PROD;
  delete env.PROD_WRITE;
  delete env.LOOK;
  if (kind === 'write') env.PROD_WRITE = '1';
  else env.LOOK = '1';
  if (a >= 0 && flags[a + 1]) env.PROD_AGENT = flags[a + 1];
  let teardown: () => Promise<void>;
  try {
    teardown = await holdProdCopy({ env, cmd: command.join(' ') });
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 1;
  }
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env });
  const pass = (signal: NodeJS.Signals) => () => child.kill(signal);
  process.on('SIGINT', pass('SIGINT'));
  process.on('SIGTERM', pass('SIGTERM'));
  const code = await new Promise<number>((resolve) => {
    child.on('error', (e) => {
      process.stderr.write(`${e.message}\n`);
      resolve(127);
    });
    child.on('close', (c) => resolve(c ?? 1));
  });
  try {
    await teardown();
  } catch {
    return code || 1;
  }
  return code;
}

const real = (path: string | undefined) => {
  try {
    return path ? realpathSync(path) : '';
  } catch {
    return '';
  }
};
if (real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exit(await main(process.argv.slice(2)));
}

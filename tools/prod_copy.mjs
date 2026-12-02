#!/usr/bin/env node
// `make prod-copy`: a duplicate of the hosted library in the local stack, for testing and
// screenshots against real data (user, 2026-11-29: "for test stack, pull down prod data as is.
// Make a dupe copy. So we can see it better. do this from now on for testing").
//
// Reads from the hosted project only: a data-only `supabase db dump` (the CLI's temporary login
// role, from SUPABASE_ACCESS_TOKEN in .env.local) and the Storage objects under the owner's
// folders. Writes to the local stack only: the hosted owner's rows under the same user id, a local
// sign-in for that id (prod-copy@test.local, a fresh password each run), and the objects. A rerun
// replaces the earlier copy. Nothing it fetches leaves this machine: the dump and the object cache
// stay in .prod-copy/ (git-ignored), and keys are never printed.
//
//   node tools/prod_copy.mjs            dump, restore, sync objects
//   node tools/prod_copy.mjs --no-dump  restore the dump already in .prod-copy/
//
// It replaces the whole copy, so it is a writer like JOURNEYS_PROD=1 (p1-prodcopy, 2026-12-01): it
// takes .prod-copy/LOCK before it reads anything, is refused while another writer holds it or a
// LOOK=1 run is looking, and logs to .prod-copy/writes.log (web/e2e/prod_lock.ts; PROD_AGENT names
// the run there). It replaces the change log too, so it clears what runs saw of the copy before
// (.prod-copy/seen.json).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The lock module is TypeScript. Node strips its types by default from 22.18; package.json allows
// 22.13, which needs the flag, so this script runs itself again with it there.
if (!process.features.typescript) {
  const again = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    { stdio: 'inherit' },
  );
  process.exit(again.status ?? 1);
}
const { agentLabel, forgetSeen, ProdCopyBusy, takeWriteLock } = await import(
  '../web/e2e/prod_lock.ts'
);

let lock;
try {
  lock = takeWriteLock({
    agent: agentLabel(),
    why: 'make prod-copy',
    cmd: ['prod_copy.mjs', ...process.argv.slice(2)].join(' '),
  });
} catch (e) {
  if (!(e instanceof ProdCopyBusy)) throw e;
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.prod-copy');
const DUMP = join(OUT, 'data.sql');
const OBJECTS = join(OUT, 'storage');
const ACCOUNT = join(OUT, 'account.txt');
const BUCKETS = ['originals', 'derived'];
const EMAIL = 'prod-copy@test.local';
// Not the owner's library: worker queues, call logs, receipts and the global sign-up list.
const EXCLUDE = [
  'app_private.jobs',
  'app_private.signup_allowlist',
  'app_private.ai_title_settings',
  'app_private.cutout_calls',
  'app_private.change_receipts',
  'app_private.account_deletions',
  'app_private.refresh_leases',
  'public.assistant_calls',
];

const args = new Set(process.argv.slice(2));
const log = (s) => process.stdout.write(`${s}\n`);

function envFile(path) {
  const env = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return env;
}

const hosted = envFile(join(ROOT, '.env.local'));
if (!hosted.SUPABASE_PROJECT_REF || !hosted.SUPABASE_ACCESS_TOKEN || !hosted.SUPABASE_URL) {
  throw new Error('.env.local needs SUPABASE_PROJECT_REF, SUPABASE_URL and SUPABASE_ACCESS_TOKEN');
}
const cliEnv = { ...process.env, SUPABASE_ACCESS_TOKEN: hosted.SUPABASE_ACCESS_TOKEN };
const cli = (argv, opts = {}) =>
  execFileSync('supabase', argv, {
    cwd: ROOT,
    env: cliEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });

const local = Object.fromEntries(
  cli(['status', '-o', 'env'])
    .split('\n')
    .map((l) => /^([A-Z_]+)="?(.*?)"?$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
if (!local.API_URL || !local.DB_URL || !local.SERVICE_ROLE_KEY) {
  throw new Error('local stack not running: run `make db-start`');
}

mkdirSync(OBJECTS, { recursive: true });

// 1. The hosted rows, data only.
if (!args.has('--no-dump')) {
  log('Dumping the hosted data (read only)…');
  cli([
    'db',
    'dump',
    '--project-ref',
    hosted.SUPABASE_PROJECT_REF,
    '--data-only',
    '-s',
    'public,app_private',
    '-x',
    EXCLUDE.join(','),
    '-f',
    DUMP,
  ]);
}
const sql = readFileSync(DUMP, 'utf8');
const counters = /INSERT INTO "app_private"\."sync_counters"[^;]*;/.exec(sql);
const owners = counters ? [...counters[0].matchAll(/\('([0-9a-f-]{36})'/g)].map((m) => m[1]) : [];
if (!owners.length) throw new Error('no owner found in the dump (app_private.sync_counters)');
log(`Owners: ${owners.length}`);

// 2. Replace the earlier copy: the local users with those ids and everything they own.
const psql = (input) =>
  execFileSync('psql', [local.DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '-'], {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
const ids = owners.map((id) => `'${id}'::uuid`).join(',');
const clearRows = `
do $$
declare r record; v uuid[] := array[${ids}];
begin
  for r in select table_schema, table_name from information_schema.columns
           where column_name = 'user_id' and table_schema in ('public', 'app_private')
             and table_name in (select table_name from information_schema.tables
                                where table_type = 'BASE TABLE' and table_schema in ('public', 'app_private'))
  loop
    execute format('delete from %I.%I where user_id = any($1)', r.table_schema, r.table_name) using v;
  end loop;
end $$;`;
psql(`delete from auth.users where id = any(array[${ids}]) or email = '${EMAIL}';`);

// 3. A local sign-in under the owner's id, made before the rows so its triggers can't collide.
const password = `pc-${randomBytes(12).toString('base64url')}`;
const adminHeaders = {
  apikey: local.SERVICE_ROLE_KEY,
  Authorization: `Bearer ${local.SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};
for (const [i, id] of owners.entries()) {
  const email = i === 0 ? EMAIL : `prod-copy-${i}@test.local`;
  const res = await fetch(`${local.API_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ id, email, password, email_confirm: true }),
  });
  if (!res.ok) throw new Error(`local user ${i}: HTTP ${res.status} ${await res.text()}`);
}

// 4. The rows, triggers off (the dump sets session_replication_role), in one transaction.
psql(`${clearRows}\n${sql}`);
log('Rows restored.');

// 5. The objects under the owners' folders, cached by size in .prod-copy/storage.
const keys = JSON.parse(
  cli(['projects', 'api-keys', '--project-ref', hosted.SUPABASE_PROJECT_REF, '-o', 'json']),
);
const secret =
  keys.find((k) => k.name === 'service_role')?.api_key ??
  keys.find((k) => k.type === 'secret')?.api_key;
if (!secret) throw new Error('no hosted service key from the Management API');
const hostedHeaders = { apikey: secret, Authorization: `Bearer ${secret}` };

async function list(bucket, prefix) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await fetch(`${hosted.SUPABASE_URL}/storage/v1/object/list/${bucket}`, {
      method: 'POST',
      headers: { ...hostedHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prefix,
        limit: 1000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      }),
    });
    if (!res.ok) throw new Error(`list ${bucket}/${prefix}: HTTP ${res.status}`);
    const page = await res.json();
    for (const e of page) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) out.push(...(await list(bucket, path)));
      else out.push({ path, size: e.metadata?.size ?? -1, type: e.metadata?.mimetype });
    }
    if (page.length < 1000) return out;
  }
}

let fetched = 0;
let uploaded = 0;
for (const bucket of BUCKETS) {
  const objects = (await Promise.all(owners.map((id) => list(bucket, id)))).flat();
  const queue = [...objects];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let o = queue.shift(); o; o = queue.shift()) {
        const file = join(OBJECTS, bucket, o.path);
        if (!existsSync(file) || statSync(file).size !== o.size) {
          const res = await fetch(
            `${hosted.SUPABASE_URL}/storage/v1/object/${bucket}/${o.path
              .split('/')
              .map(encodeURIComponent)
              .join('/')}`,
            { headers: hostedHeaders },
          );
          if (!res.ok) throw new Error(`get ${bucket}/${o.path}: HTTP ${res.status}`);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          fetched++;
        }
        const put = await fetch(
          `${local.API_URL}/storage/v1/object/${bucket}/${o.path
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`,
          {
            method: 'POST',
            headers: {
              apikey: local.SERVICE_ROLE_KEY,
              Authorization: `Bearer ${local.SERVICE_ROLE_KEY}`,
              'Content-Type': o.type || 'application/octet-stream',
              'x-upsert': 'true',
            },
            body: readFileSync(file),
          },
        );
        if (!put.ok)
          throw new Error(`put ${bucket}/${o.path}: HTTP ${put.status} ${await put.text()}`);
        uploaded++;
      }
    }),
  );
}
log(`Objects: ${uploaded} in the local stack (${fetched} fetched, the rest from the cache).`);

writeFileSync(
  ACCOUNT,
  `# The local copy of the hosted library (tools/prod_copy.mjs). Local stack only.\n${EMAIL}\n${password}\n`,
);
log(`Sign-in for the copy: ${ACCOUNT}`);
forgetSeen();
lock.release();

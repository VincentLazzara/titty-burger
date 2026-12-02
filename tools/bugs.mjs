#!/usr/bin/env node
// `make bugs`: the open bug reports as Markdown, for an agent to start a bug round from (user,
// 2026-11-29: "Add quick bug note from saver, makes it easier than typing and pasting to claude").
// A report is a note the web library's "Report a problem" saved (web/src/data/report.ts): tagged
// `bug`, filed in "Saver feedback", its text, its pictures and a Context section. A note is open
// until it has the tag `fixed`. Run `make prod-copy` first: this reads the local stack's copy of
// the hosted library and never the hosted project.
//
// Read only: one read-only transaction of the local database. Each picture is copied to
// .prod-copy/bugs/<asset id>.<ext> (git-ignored), where an agent can open it: from the copy's
// object cache (.prod-copy/storage), or, for a report saved against the local stack itself, from
// local Storage.
//
//   node tools/bugs.mjs                  the copy's owner (prod-copy@test.local)
//   node tools/bugs.mjs --user <email>   another local user
//   node tools/bugs.mjs --rows <file>    print notes from a JSON file instead (tools/tests)
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EMAIL = 'prod-copy@test.local';
const ASSET = /saver-asset:([0-9a-f-]{36})/gi;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

// The open notes of one user, with their tags, collections and pictures, as one JSON array.
const QUERY = `
begin transaction read only;
with owner as (select id from auth.users where email = :'email'),
open_notes as (
  select i.* from public.items i
  where i.user_id in (select id from owner)
    and i.type = 'note' and i.deleted_at is null and i.purged_at is null
    and exists (select 1 from public.item_tags t
                where t.item_id = i.id and t.deleted_at is null and t.tag_norm = 'bug')
    and not exists (select 1 from public.item_tags t
                    where t.item_id = i.id and t.deleted_at is null and t.tag_norm = 'fixed')
)
select coalesce(json_agg(json_build_object(
  'id', n.id,
  'created_at', n.created_at,
  'body_md', n.body_md,
  'conflict', n.conflict,
  'tags', (select coalesce(json_agg(t.tag order by t.added_at, t.id), '[]') from public.item_tags t
           where t.item_id = n.id and t.deleted_at is null),
  'collections', (select coalesce(json_agg(c.name order by c.name), '[]')
                  from public.item_collections ic join public.collections c on c.id = ic.collection_id
                  where ic.item_id = n.id and ic.deleted_at is null and c.deleted_at is null),
  'assets', (select coalesce(json_agg(json_build_object(
               'id', a.id, 'mime', a.mime, 'width', a.width, 'height', a.height,
               'bucket', a.bucket, 'storage_path', a.storage_path, 'state', a.state)), '[]')
             from public.assets a where a.item_id = n.id and a.deleted_at is null)
) order by n.created_at, n.id), '[]')
from open_notes n;
commit;
`;

/** The note's first line of text, as its heading. */
export function headline(body) {
  const line = (body ?? '')
    .split('\n')
    .map((l) => l.replace(/^#+\s*|^[-*>]\s+/, '').trim())
    .find((l) => l && !l.startsWith('![') && !l.startsWith('```'));
  if (!line) return '(no text)';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Markdown for the notes; `file(asset)` names a picture's local file, or null. */
export function render(notes, file) {
  const out = [`# Open bugs: ${notes.length}`, ''];
  out.push(
    'From the local stack (`make prod-copy`), read only. A note stays open until it has the tag `fixed`.',
    '',
  );
  notes.forEach((note, n) => {
    const assets = new Map(note.assets.map((a) => [a.id, a]));
    const where = (id) => {
      const a = assets.get(id);
      const path = a && file(a);
      return path ?? `missing-picture:${id}`;
    };
    const saved = String(note.created_at)
      .replace('T', ' ')
      .replace(/\.\d+/, '')
      .replace(/\+00(:00)?$/, ' UTC');
    const meta = [
      `note \`${note.id}\``,
      `saved ${saved}`,
      ...note.collections,
      note.tags.map((t) => `#${t}`).join(' '),
    ];
    if (note.conflict) meta.push('has a conflicting version');
    out.push(`## ${n + 1}. ${headline(note.body_md)}`, '', meta.filter(Boolean).join(' · '), '');
    const pictures = note.assets.map((a) => {
      const path = file(a);
      const size = a.width && a.height ? `, ${a.width}×${a.height}` : '';
      return `- ${path ?? `not available here (${a.state})`} (${a.mime}${size})`;
    });
    if (pictures.length) out.push('Pictures:', ...pictures, '');
    out.push((note.body_md ?? '').replace(ASSET, (_, id) => where(id)).trimEnd(), '', '---', '');
  });
  return `${out.join('\n').trimEnd()}\n`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A relative path of plain segments: no `..`, `.`, empty or absolute part, no backslash. */
export function safePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every((part) => part && part !== '.' && part !== '..');
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/**
 * The picture as a file with its extension under `root`/.prod-copy/bugs, relative to `root`, or
 * null. `fetchBytes(asset)` reads one the cache does not have (local Storage), or is absent.
 */
export async function pictureFile(root, asset, fetchBytes) {
  // Names from the database only become paths when they cannot leave the cache.
  if (!UUID.test(String(asset.id)) || !safePath(asset.bucket) || !safePath(asset.storage_path))
    return null;
  const ext = EXT[asset.mime] ?? asset.mime?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ?? 'bin';
  const target = join(root, '.prod-copy/bugs', `${asset.id}.${ext || 'bin'}`);
  if (!existsSync(target)) {
    const cached = join(root, '.prod-copy/storage', asset.bucket ?? '', asset.storage_path ?? '');
    if (asset.storage_path && existsSync(cached)) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(cached, target);
    } else {
      const bytes = fetchBytes && asset.state === 'uploaded' ? await fetchBytes(asset) : null;
      if (!bytes) return null;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }
  return relative(root, target);
}

async function pictures(root, notes, fetchBytes) {
  const paths = new Map();
  for (const a of notes.flatMap((n) => n.assets)) {
    const path = await pictureFile(root, a, fetchBytes).catch(() => null);
    if (path) paths.set(a.id, path);
  }
  return (a) => paths.get(a.id) ?? null;
}

function localStack() {
  const env = execFileSync('supabase', ['status', '-o', 'env'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const local = Object.fromEntries(
    env
      .split('\n')
      .map((l) => /^([A-Z_]+)="?(.*?)"?$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );
  if (!local.DB_URL) throw new Error('local stack not running: run `make db-start`');
  return local;
}

async function main() {
  const rows = arg('--rows');
  if (rows) {
    const root = arg('--root') ?? ROOT;
    const notes = JSON.parse(readFileSync(rows, 'utf8'));
    process.stdout.write(render(notes, await pictures(root, notes)));
    return;
  }
  const local = localStack();
  const email = arg('--user') ?? EMAIL;
  const json = execFileSync(
    'psql',
    [
      local.DB_URL,
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      `email=${email}`,
      '-f',
      '-',
    ],
    { input: QUERY, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const notes = JSON.parse(json.trim() || '[]');
  // Never the hosted project: local Storage, with the local stack's own key.
  const fetchBytes = async (a) => {
    if (!local.SERVICE_ROLE_KEY) return null;
    const path = a.storage_path.split('/').map(encodeURIComponent).join('/');
    const res = await fetch(`${local.API_URL}/storage/v1/object/${a.bucket}/${path}`, {
      headers: {
        apikey: local.SERVICE_ROLE_KEY,
        Authorization: `Bearer ${local.SERVICE_ROLE_KEY}`,
      },
    });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  };
  process.stdout.write(render(notes, await pictures(ROOT, notes, fetchBytes)));
}

await main();

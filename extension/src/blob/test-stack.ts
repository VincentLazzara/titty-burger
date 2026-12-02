// Local Supabase stack helpers for tests (`supabase start`). URL and keys come from
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_JWT_SECRET, else from
// `supabase status -o env` in the repository.
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

export interface Stack {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  jwtSecret: string;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
}

function statusEnv(): Record<string, string> {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin')];
  const binary = dirs.map((d) => join(d, 'supabase')).find((p) => existsSync(p));
  if (!binary) throw new Error('supabase CLI not found');
  const out = execFileSync(binary, ['status', '-o', 'env'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const values: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (match) values[match[1]] = match[2];
  }
  return values;
}

export function loadStack(): Stack {
  const env = process.env;
  const status =
    env.SUPABASE_URL &&
    env.SUPABASE_ANON_KEY &&
    env.SUPABASE_SERVICE_ROLE_KEY &&
    env.SUPABASE_JWT_SECRET
      ? {}
      : statusEnv();
  const stack = {
    url: env.SUPABASE_URL ?? status.API_URL,
    anonKey: env.SUPABASE_ANON_KEY ?? status.ANON_KEY,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY ?? status.SERVICE_ROLE_KEY,
    jwtSecret: env.SUPABASE_JWT_SECRET ?? status.JWT_SECRET,
  };
  if (!stack.url || !stack.anonKey || !stack.serviceRoleKey || !stack.jwtSecret) {
    throw new Error('local stack not found: run `supabase start`');
  }
  return stack;
}

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

/** A confirmed user made through the Auth admin API, signed in with email and password. */
export async function createUser(stack: Stack, prefix = 'wp06'): Promise<TestUser> {
  const email = `${prefix}-${randomUUID()}@test.local`;
  const password = `pw-${randomUUID()}`;
  const admin = { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}` };
  const created = await json(
    await fetch(`${stack.url}/auth/v1/admin/users`, {
      method: 'POST',
      headers: { ...admin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true }),
    }),
    'create user',
  );
  return {
    id: String(created.id),
    email,
    password,
    accessToken: await signIn(stack, email, password),
  };
}

export async function signIn(stack: Stack, email: string, password: string): Promise<string> {
  const session = await json(
    await fetch(`${stack.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: stack.anonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    }),
    'sign in',
  );
  return String(session.access_token);
}

/** An access token for the user that expired a minute ago (HS256 with the local JWT secret). */
export function expiredToken(stack: Stack, userId: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = part({ alg: 'HS256', typ: 'JWT' });
  const body = part({
    sub: userId,
    role: 'authenticated',
    aud: 'authenticated',
    iat: now - 3660,
    exp: now - 60,
  });
  const sig = createHmac('sha256', stack.jwtSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export async function rpc(
  stack: Stack,
  token: string,
  name: string,
  p: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return json(
    await fetch(`${stack.url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: stack.anonKey,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ p }),
    }),
    name,
  );
}

let counter = 0;

/** An HLC version string (02 §6) for this device. */
export function hlc(device: string): string {
  counter += 1;
  return `${String(Date.now()).padStart(15, '0')}:${String(counter % 100000).padStart(5, '0')}:${device}`;
}

/** One sync_push change with every field at the same version. */
export function change(
  entity: string,
  id: string,
  fields: Record<string, unknown>,
  device: string,
) {
  const version = hlc(device);
  return {
    client_change_id: randomUUID(),
    entity,
    id,
    op: 'upsert',
    fields,
    versions: Object.fromEntries(Object.keys(fields).map((k) => [k, version])),
  };
}

export async function push(stack: Stack, token: string, device: string, changes: object[]) {
  const res = await rpc(stack, token, 'sync_push', {
    protocol_version: 1,
    device_id: device,
    changes,
  });
  const acks = res.acks as { status: string }[];
  const bad = acks.filter((a) => a.status !== 'applied');
  if (bad.length) throw new Error(`sync_push: ${JSON.stringify(bad)}`);
  return res;
}

/** The user's asset row as RLS shows it. */
export async function serverAsset(stack: Stack, token: string, id: string) {
  const res = await fetch(`${stack.url}/rest/v1/assets?id=eq.${id}&select=*`, {
    headers: { apikey: stack.anonKey, authorization: `Bearer ${token}` },
  });
  const rows = (await res.json()) as Record<string, unknown>[];
  return rows[0];
}

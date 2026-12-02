// The caller's user id from GoTrue (as fetch-url does); null when the token is missing or invalid.

import type { RpcDeps } from "./rpc.ts";

export type Caller = { uid: string; jwt: string };

export async function authenticate(
  req: Request,
  deps: RpcDeps,
): Promise<Caller | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const res = await deps.fetch(`${deps.env.supabaseUrl}/auth/v1/user`, {
    headers: { authorization: `Bearer ${m[1]}`, apikey: deps.env.anonKey },
  });
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const user = await res.json() as { id?: string };
  return user.id ? { uid: user.id, jwt: m[1] } : null;
}

export const json = (status: number, body: unknown) =>
  Response.json(body, { status });

/** The request body as an object, at most `maxBytes`; null when it is not one. */
export async function readBody(
  req: Request,
  maxBytes: number,
): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// PostgREST calls with the caller's JWT: every read and write is scoped by auth.uid() and goes
// through apply_change. The assistant functions never read the service role key (ADR-0011).

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface RpcDeps {
  env: { supabaseUrl: string; anonKey: string };
  fetch: FetchFn;
}

export class RpcError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`rpc failed with HTTP ${status}: ${body.slice(0, 200)}`);
  }
}

export async function rpc(
  deps: RpcDeps,
  jwt: string,
  name: string,
  p: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await deps.fetch(`${deps.env.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${jwt}`,
      apikey: deps.env.anonKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({ p }),
  });
  const text = await res.text();
  if (!res.ok) throw new RpcError(res.status, text);
  return JSON.parse(text) as Record<string, unknown>;
}

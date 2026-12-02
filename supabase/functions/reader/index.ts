// Entry point. Logic and tests: handler.ts, article.ts, fetch.ts, store.ts, *_test.ts.
// Secrets: READER_SECRET (also Vault reader_secret, which pg_cron sends; Vault reader_url is this
// function's URL). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the runtime. The gateway
// must not require a JWT (config.toml verify_jwt = false): pg_net sends the shared secret instead.
// Dependencies are pinned in deno.json (no lockfile: the edge runtime cannot read Deno 2.9's).
import { denoResolver } from "../fetch-url/policy.ts";
import { handle } from "./handler.ts";
import { SupabaseStore } from "./store.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
const store = new SupabaseStore(
  get("SUPABASE_URL"),
  get("SUPABASE_SERVICE_ROLE_KEY"),
);

Deno.serve(async (req) => {
  try {
    return await handle(req, {
      secret: get("READER_SECRET"),
      store,
      fetch: (input, init) => fetch(input, init),
      resolve: denoResolver,
    });
  } catch (e) {
    // The error's name only: never a key, a URL or page content.
    console.error("reader: unexpected error", (e as Error).name);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

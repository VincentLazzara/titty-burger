// Entry point. Logic and tests: handler.ts, policy.ts, index_test.ts.
import { handle } from "./handler.ts";
import { denoResolver } from "./policy.ts";

const env = {
  supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
};

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, fetch, resolve: denoResolver });
  } catch (e) {
    console.error("fetch-url: unexpected error", e);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

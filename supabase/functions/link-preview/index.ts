// Entry point. Logic and tests: handler.ts, parse.ts, *_test.ts.
import { corsHeaders, handle } from "./handler.ts";
import { denoResolver } from "../fetch-url/policy.ts";

const env = {
  supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
};

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, fetch, resolve: denoResolver });
  } catch (e) {
    console.error("link-preview: unexpected error", e);
    return Response.json({ error: "internal" }, {
      status: 500,
      headers: corsHeaders(req),
    });
  }
});

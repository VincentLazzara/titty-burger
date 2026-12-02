// Entry point. Logic and tests: handler.ts, fal.ts, handler_test.ts, fal_test.ts. Secret: FAL_KEY (function
// secret; without it every call answers 503 cutout_unavailable). FAL_BASE_URL (optional) points the fal call at a
// stub for local e2e; default https://fal.run. SUPABASE_URL and SUPABASE_ANON_KEY come from the runtime. The gateway
// checks the caller's JWT (config.toml verify_jwt = true) and lets the CORS preflight through.
import { corsHeaders } from "../link-preview/handler.ts";
import { handle } from "./handler.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
const env = {
  supabaseUrl: get("SUPABASE_URL"),
  anonKey: get("SUPABASE_ANON_KEY"),
  falKey: get("FAL_KEY"),
  falBaseUrl: get("FAL_BASE_URL") || undefined,
};

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, fetch });
  } catch (e) {
    // The error's name only: never the key or image data.
    console.error("cutout: unexpected error", (e as Error).name);
    return Response.json({ error: "cutout_failed", retryable: true }, {
      status: 502,
      headers: corsHeaders(req),
    });
  }
});

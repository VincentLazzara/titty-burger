// Entry point. Logic and tests: handler.ts, prompts.ts, schema.json, index_test.ts.
import { httpClaude } from "../_shared/assistant/claude_http.ts";
import { handle } from "./handler.ts";

const env = {
  supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
};
const claude = httpClaude(Deno.env.get("ANTHROPIC_API_KEY") ?? "");

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, fetch, claude });
  } catch (e) {
    console.error("assistant-research: unexpected error", e);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

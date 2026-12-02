// Entry point. Logic and tests: handler.ts, prompt.ts, rule.ts, schema.json, index_test.ts,
// rule_test.ts. Secrets: OPENROUTER_API_KEY (function secret; optional AI_RULES_MODEL, default
// DeepSeek V4.1 Flash). SUPABASE_URL and SUPABASE_ANON_KEY come from the runtime. The gateway
// checks the caller's JWT (config.toml verify_jwt = true) and lets the CORS preflight through.
import {
  OPENROUTER_TITLE_MODEL,
  openRouterClaude,
} from "../_shared/assistant/openrouter.ts";
import { handle } from "./handler.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
const env = {
  supabaseUrl: get("SUPABASE_URL"),
  anonKey: get("SUPABASE_ANON_KEY"),
};
const routerKey = get("OPENROUTER_API_KEY");
const claude = routerKey ? openRouterClaude(routerKey) : null;
const model = get("AI_RULES_MODEL") || OPENROUTER_TITLE_MODEL;

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, fetch, claude, model });
  } catch (e) {
    // The error's name only: never a key or the user's sentence.
    console.error("assistant-rule: unexpected error", (e as Error).name);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

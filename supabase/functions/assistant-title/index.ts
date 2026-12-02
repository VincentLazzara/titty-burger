// Entry point. Logic and tests: handler.ts, prompt.ts, schema.json, store.ts, index_test.ts.
// Secrets: OPENROUTER_API_KEY (WP-10.45; optional AI_TITLES_MODEL) or ANTHROPIC_API_KEY (function secret only) and AI_TITLES_SECRET (also Vault
// ai_titles_secret, which pg_cron sends). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the
// runtime. The gateway must not require a JWT (config.toml verify_jwt = false): pg_net sends the
// shared secret instead.
import { MODELS } from "../_shared/assistant/claude.ts";
import { httpClaude } from "../_shared/assistant/claude_http.ts";
import {
  OPENROUTER_TITLE_MODEL,
  openRouterClaude,
} from "../_shared/assistant/openrouter.ts";
import { handle } from "./handler.ts";
import { SupabaseStore } from "./store.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
// WP-10.45: OpenRouter (AI_TITLES_MODEL, default DeepSeek V4.1 Flash) when its key is set, else
// Anthropic (claude-haiku-5-5).
const routerKey = get("OPENROUTER_API_KEY");
const apiKey = get("ANTHROPIC_API_KEY");
const claude = routerKey
  ? openRouterClaude(routerKey)
  : apiKey
  ? httpClaude(apiKey)
  : null;
const model = routerKey
  ? get("AI_TITLES_MODEL") || OPENROUTER_TITLE_MODEL
  : MODELS.tag;
const store = new SupabaseStore(
  get("SUPABASE_URL"),
  get("SUPABASE_SERVICE_ROLE_KEY"),
);

Deno.serve(async (req) => {
  try {
    return await handle(req, {
      secret: get("AI_TITLES_SECRET"),
      store,
      claude,
      model,
    });
  } catch (e) {
    // The error's name only: never a key, a title or a picture.
    console.error("assistant-title: unexpected error", (e as Error).name);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

// Entry point. Logic and tests: handler.ts, webpush.ts, store.ts, index_test.ts.
// Secrets (scripts/vapid-keys.sh writes the local ones; WP-10.30 sets the hosted ones):
// AUCTION_ALERTS_SECRET (also Vault auction_alerts_secret), VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
// VAPID_SUBJECT. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the runtime.
import { handle } from "./handler.ts";
import { PostgrestStore } from "./store.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
const env = {
  secret: get("AUCTION_ALERTS_SECRET"),
  vapidPublicKey: get("VAPID_PUBLIC_KEY"),
  vapidPrivateKey: get("VAPID_PRIVATE_KEY"),
  vapidSubject: get("VAPID_SUBJECT"),
};
const store = new PostgrestStore(
  get("SUPABASE_URL"),
  get("SUPABASE_SERVICE_ROLE_KEY"),
);

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, store, fetch, now: () => new Date() });
  } catch (e) {
    // The error's name only: a store error's message names an RPC, never a key or an endpoint.
    console.error("auction-alerts: unexpected error", (e as Error).name);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

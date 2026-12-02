// Entry point. Logic and tests: handler.ts, apns.ts, store.ts, index_test.ts.
import { handle } from "./handler.ts";
import { PostgrestStore } from "./store.ts";

const get = (name: string) => Deno.env.get(name) ?? "";
const env = {
  secret: get("SEND_APNS_SECRET"),
  keyId: get("APNS_KEY_ID"),
  teamId: get("APNS_TEAM_ID"),
  privateKey: get("APNS_PRIVATE_KEY"),
};
const store = new PostgrestStore(
  get("SUPABASE_URL"),
  get("SUPABASE_SERVICE_ROLE_KEY"),
);

Deno.serve(async (req) => {
  try {
    return await handle(req, { env, store, fetch, now: () => new Date() });
  } catch (e) {
    console.error("send-apns: unexpected error", e);
    return Response.json({ error: "internal" }, { status: 500 });
  }
});

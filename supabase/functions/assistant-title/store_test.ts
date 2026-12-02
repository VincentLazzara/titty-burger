// deno:assistant-title store: PostgREST and Storage calls with the service role; a fake fetch.
import { assertEquals } from "../_shared/assert.ts";
import { SupabaseStore, type TitleImage } from "./store.ts";

const IMAGE: TitleImage = {
  asset_id: "a1",
  role: "thumbnail",
  bucket: "derived",
  path: "user-1/ab cd",
  mime: "image/jpeg",
  bytes: 3,
};

Deno.test("claims the title queue and downloads with the service role", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/rpc/job_claim")) {
      return Promise.resolve(Response.json({ jobs: [{ job_id: "j1" }] }));
    }
    return Promise.resolve(new Response(new Uint8Array([7, 8, 9])));
  };
  const store = new SupabaseStore("https://stack.test", "service-key", fetch);
  assertEquals((await store.claim(6, 180)).length, 1);
  assertEquals(JSON.parse(String(calls[0].init?.body)), {
    p: { queue: "title", max: 6, vt_seconds: 180 },
  });
  const headers = calls[0].init?.headers as Record<string, string>;
  assertEquals(headers.authorization, "Bearer service-key");
  assertEquals(await store.download(IMAGE, 10), new Uint8Array([7, 8, 9]));
  assertEquals(
    calls[1].url,
    "https://stack.test/storage/v1/object/authenticated/derived/user-1/ab%20cd",
  );
});

Deno.test("a picture over the limit is not downloaded or not kept", async () => {
  let fetched = 0;
  const fetch = () => {
    fetched++;
    return Promise.resolve(new Response(new Uint8Array(20)));
  };
  const store = new SupabaseStore("https://stack.test", "k", fetch);
  assertEquals(await store.download({ ...IMAGE, bytes: 50 }, 10), null);
  assertEquals(fetched, 0, "the row's size already says it is too large");
  assertEquals(await store.download(IMAGE, 10), null, "the body is cut off");
  const missing = new SupabaseStore(
    "https://stack.test",
    "k",
    () => Promise.resolve(new Response("no", { status: 404 })),
  );
  assertEquals(await missing.download(IMAGE, 10), null);
});

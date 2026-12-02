// deno:reader store: the worker's job protocol over PostgREST, and Storage, with the service role;
// a fake fetch.
import { assert, assertEquals } from "../_shared/assert.ts";
import { sha256Hex } from "../fetch-url/handler.ts";
import {
  type ArchiveJob,
  authHeaders,
  ObjectTooLarge,
  STORE_TIMEOUT_MS,
  StoreError,
  SupabaseStore,
} from "./store.ts";

const JOB: ArchiveJob = {
  job_id: "j1",
  claim_token: "t1",
  kind: "archive",
  user_id: "u1",
  item_id: "i1",
  input_key: "url:https://blog.example.com/p",
  attempts: 1,
  inputs: { source_url: "https://blog.example.com/p" },
};
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig";

function recorder(answer: (url: string) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(answer(url));
  };
  return { calls, fetch };
}
async function assertRejects<E extends Error>(
  fn: () => Promise<unknown>,
  type: new (...args: never[]) => E,
): Promise<E> {
  try {
    await fn();
  } catch (e) {
    assert(e instanceof type, `expected ${type.name}, got ${e}`);
    return e;
  }
  throw new Error("expected a rejection");
}

const body = (init?: RequestInit) => JSON.parse(String(init?.body));
const headers = (init?: RequestInit) => init?.headers as Record<string, string>;

Deno.test("claims the archive queue and answers through job_complete and job_fail", async () => {
  const { calls, fetch } = recorder((url) =>
    url.endsWith("/job_claim")
      ? Response.json({ jobs: [JOB], server_time: "x" })
      : url.endsWith("/job_complete")
      ? Response.json({
        status: "invalid",
        error: { index: 1, field: "sha256" },
      })
      : Response.json({ status: "queued" })
  );
  const store = new SupabaseStore("https://stack.test", JWT, fetch);
  assertEquals(await store.claim(1, 180), [JOB]);
  assertEquals(calls[0].url, "https://stack.test/rest/v1/rpc/job_claim");
  assertEquals(body(calls[0].init), {
    p: { queue: "archive", max: 1, vt_seconds: 180 },
  });
  assertEquals(headers(calls[0].init).authorization, `Bearer ${JWT}`);
  assertEquals(headers(calls[0].init).apikey, JWT);

  const outputs = [{
    entity: "reading_content",
    fields: { state: "available" },
  }];
  assertEquals(await store.complete(JOB, outputs), {
    status: "invalid",
    error: { index: 1, field: "sha256" },
  });
  assertEquals(body(calls[1].init), {
    p: {
      job_id: "j1",
      claim_token: "t1",
      input_key: "url:https://blog.example.com/p",
      outputs,
    },
  });

  assertEquals(
    await store.fail(JOB, {
      error: "msg",
      retryable: false,
      outcome: "unsupported",
    }),
    "queued",
  );
  assertEquals(body(calls[2].init), {
    p: {
      job_id: "j1",
      claim_token: "t1",
      error: "msg",
      retryable: false,
      outcome: "unsupported",
    },
  });
  await store.fail(JOB, { error: "msg", retryable: true });
  assertEquals(
    "outcome" in body(calls[3].init).p,
    false,
    "no outcome unless unsupported",
  );
});

Deno.test("an RPC error is thrown without the response body", async () => {
  const { fetch } = recorder(() =>
    Response.json({ message: "permission denied" }, { status: 403 })
  );
  const store = new SupabaseStore("https://stack.test", JWT, fetch);
  const e = await assertRejects(() => store.claim(1, 180), StoreError);
  assertEquals(e.message, "job_claim: HTTP 403");
});

Deno.test("an sb_secret key goes in apikey only", () => {
  assertEquals(authHeaders("sb_secret_abc"), { apikey: "sb_secret_abc" });
  assertEquals(authHeaders(JWT), {
    apikey: JWT,
    authorization: `Bearer ${JWT}`,
  });
});

Deno.test("uploads to derived/{user_id}/{sha256}; an object already there is kept", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const sha = await sha256Hex(bytes);
  const { calls, fetch } = recorder(() =>
    Response.json({ statusCode: "409", error: "Duplicate" }, { status: 400 })
  );
  const store = new SupabaseStore("https://stack.test", JWT, fetch);
  assertEquals(await store.upload("u1", bytes, "image/png"), {
    path: `u1/${sha}`,
    sha256: sha,
    bytes: 3,
  });
  assertEquals(
    calls[0].url,
    `https://stack.test/storage/v1/object/derived/u1/${sha}`,
  );
  assertEquals(calls[0].init?.method, "POST");
  assertEquals(headers(calls[0].init)["content-type"], "image/png");
  assertEquals(headers(calls[0].init)["x-upsert"], "false");

  const broken = new SupabaseStore(
    "https://stack.test",
    JWT,
    recorder(() => new Response("no", { status: 500 })).fetch,
  );
  await assertRejects(
    () => broken.upload("u1", bytes, "image/png"),
    StoreError,
  );
});

Deno.test("downloads a snapshot with the service role", async () => {
  const { calls, fetch } = recorder(() => new Response(new Uint8Array([7, 8])));
  const store = new SupabaseStore("https://stack.test", JWT, fetch);
  assertEquals(
    await store.download("originals", "u1/ab cd", 2),
    new Uint8Array([7, 8]),
  );
  assertEquals(
    calls[0].url,
    "https://stack.test/storage/v1/object/authenticated/originals/u1/ab%20cd",
  );
  const missing = new SupabaseStore(
    "https://stack.test",
    JWT,
    recorder(() => new Response("no", { status: 404 })).fetch,
  );
  await assertRejects(
    () => missing.download("originals", "u1/x", 10),
    StoreError,
  );
});

Deno.test("a download stops at its byte limit, whatever the length header says", async () => {
  let pulled = 0;
  const endless = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(1024));
        },
      }),
    );
  const store = new SupabaseStore(
    "https://stack.test",
    JWT,
    recorder(endless).fetch,
  );
  await assertRejects(
    () => store.download("originals", "u1/x", 4096),
    ObjectTooLarge,
  );
  assert(pulled <= 6, `read ${pulled} chunks`);
  const declared = new SupabaseStore(
    "https://stack.test",
    JWT,
    recorder(() =>
      new Response("x".repeat(20), { headers: { "content-length": "20" } })
    ).fetch,
  );
  await assertRejects(
    () => declared.download("originals", "u1/x", 10),
    ObjectTooLarge,
  );
});

Deno.test("every RPC and Storage call has a time limit", async () => {
  const { calls, fetch } = recorder((url) =>
    url.includes("/rpc/")
      ? Response.json({ jobs: [] })
      : new Response(new Uint8Array([1]))
  );
  const store = new SupabaseStore("https://stack.test", JWT, fetch);
  await store.claim(1, 180);
  await store.complete(JOB, []);
  await store.fail(JOB, { error: "x", retryable: true });
  await store.download("originals", "u1/x", 1);
  await store.upload("u1", new Uint8Array([1]), "image/png");
  assertEquals(calls.length, 5);
  for (const c of calls) assert(c.init?.signal instanceof AbortSignal, c.url);
  assert(STORE_TIMEOUT_MS <= 30_000);
  // A call that never answers is aborted.
  const hung = new SupabaseStore(
    "https://stack.test",
    JWT,
    (_url, init) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal!.reason),
        )
      ),
    20,
  );
  const t0 = performance.now();
  await assertRejects(() => hung.claim(1, 180), Error);
  assert(performance.now() - t0 < 2_000);
});

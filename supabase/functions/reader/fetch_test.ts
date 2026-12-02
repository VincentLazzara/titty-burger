// deno:reader fetch: the page fetch's time cap and type check; a fake fetch, no network.
import { assert, assertEquals } from "../_shared/assert.ts";
import { PolicyError, type Resolver } from "../fetch-url/policy.ts";
import { fetchPage, NotHtml } from "./fetch.ts";
import { fetchFailure } from "./handler.ts";

const resolve: Resolver = (_host, type) =>
  Promise.resolve(type === "AAAA" ? [] : ["93.184.216.34"]);

Deno.test("a page that does not answer in time fails as a retryable timeout", async () => {
  let aborted = false;
  const hung = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(init.signal!.reason);
      })
    );
  const t0 = performance.now();
  let error: unknown;
  try {
    await fetchPage("https://slow.example.com/", { fetch: hung, resolve }, {
      maxBytes: 1024,
      timeoutMs: 30,
    });
  } catch (e) {
    error = e;
  }
  assert(performance.now() - t0 < 2_000);
  assert(
    error instanceof PolicyError && error.reason === "timeout",
    `${error}`,
  );
  assert(aborted, "the request is aborted");
  const job = fetchFailure(error);
  assertEquals([job.code, job.retryable], ["timeout", true]);
});

Deno.test("a body that stalls after the headers also hits the time cap", async () => {
  const stalled = () =>
    Promise.resolve(
      new Response(new ReadableStream<Uint8Array>({ pull() {} }), {
        headers: { "content-type": "text/html" },
      }),
    );
  let error: unknown;
  try {
    await fetchPage("https://slow.example.com/", { fetch: stalled, resolve }, {
      maxBytes: 1024,
      timeoutMs: 30,
    });
  } catch (e) {
    error = e;
  }
  assert(
    error instanceof PolicyError && error.reason === "timeout",
    `${error}`,
  );
});

Deno.test("only text/html is a page", async () => {
  for (const type of ["application/xhtml+xml", "text/plain", "text/htmlx"]) {
    const answer = () =>
      Promise.resolve(
        new Response("<p>x</p>", { headers: { "content-type": type } }),
      );
    let error: unknown;
    try {
      await fetchPage("https://a.example.com/", { fetch: answer, resolve });
    } catch (e) {
      error = e;
    }
    assert(error instanceof NotHtml, type);
  }
  const ok = await fetchPage("https://a.example.com/", {
    fetch: () =>
      Promise.resolve(
        new Response("<p>x</p>", {
          headers: { "content-type": "TEXT/HTML; charset=utf-8" },
        }),
      ),
    resolve,
  });
  assertEquals(ok.html, "<p>x</p>");
});

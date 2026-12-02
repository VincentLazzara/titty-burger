// deno:assistant-title (WP-10.38). The store (job_claim, ai_title_complete, ai_title_fail,
// Storage) and Claude are fakes; no network, no API calls.
import { assert, assertEquals } from "../_shared/assert.ts";
import type {
  Claude,
  ClaudeMessage,
  ClaudeParams,
} from "../_shared/assistant/claude.ts";
import { ClaudeError } from "../_shared/assistant/claude_http.ts";
import {
  fenceFor,
  PROMPT_VERSION,
  titlesDisagree,
  userText,
} from "./prompt.ts";
import { costUsd } from "../_shared/assistant/budget.ts";
import {
  cleanCurrentTitle,
  cleanTitle,
  domainStem,
  handle,
  MAX_JOBS,
  NOTE_FORMAT_MAX,
  PICTURE_ATTEMPTS,
  safeFormat,
  SECRET_HEADER,
  type Source,
  TEMPERATURE,
  validResult,
  webTitle,
} from "./handler.ts";
import type {
  Completion,
  Failure,
  Store,
  TitleImage,
  TitleJob,
} from "./store.ts";

const SECRET = "s3cret-for-tests";
const HEX =
  "caf2421abbea00f89e0eba367fd0caf2421abbea00f89e0eba367fd0caf24210.jpg";
const GOOD = {
  title: "Ink Poem",
  facts: {
    dimensions: "21.5 x 9 in",
    count: 1,
    materials: ["ink on paper"],
    brand: "",
    details: ["Signed", "Framed"],
  },
};

function job(n: number, inputs: TitleJob["inputs"]): TitleJob {
  return {
    job_id: `job-${n}`,
    claim_token: `token-${n}`,
    user_id: "user-1",
    item_id: `item-${n}`,
    input_key: "title:v1",
    attempts: 1,
    inputs,
  };
}

const IMAGE: TitleImage = {
  asset_id: "asset-1",
  role: "thumbnail",
  bucket: "derived",
  path: "user-1/abc",
  mime: "image/jpeg",
  bytes: 4,
};

type Seen = {
  claude: ClaudeParams[];
  completed: [TitleJob, Completion][];
  failed: [TitleJob, Failure][];
  downloads: TitleImage[];
  claims: number;
};

function fakes(opts: {
  jobs?: TitleJob[];
  answers?: (unknown | Error)[];
  stop?: string;
  bytes?: Uint8Array | null;
  complete?: () => Promise<string>;
} = {}) {
  const seen: Seen = {
    claude: [],
    completed: [],
    failed: [],
    downloads: [],
    claims: 0,
  };
  const answers = [...(opts.answers ?? [GOOD])];
  const store: Store = {
    claim() {
      seen.claims++;
      return Promise.resolve(seen.claims === 1 ? opts.jobs ?? [] : []);
    },
    complete(j, done) {
      seen.completed.push([j, done]);
      return opts.complete ? opts.complete() : Promise.resolve("done");
    },
    fail(j, failure) {
      seen.failed.push([j, failure]);
      return Promise.resolve(failure.retryable ? "queued" : "failed");
    },
    download(image) {
      seen.downloads.push(image);
      return Promise.resolve(
        opts.bytes === undefined ? new Uint8Array([1, 2, 3, 4]) : opts.bytes,
      );
    },
  };
  const claude: Claude = {
    create(params) {
      seen.claude.push(params);
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) return Promise.reject(answer);
      const message: ClaudeMessage = {
        id: "msg_1",
        model: params.model,
        stop_reason: opts.stop ?? "end_turn",
        content: [{
          type: "text",
          text: typeof answer === "string" ? answer : JSON.stringify(answer),
        }],
        usage: { input_tokens: 800, output_tokens: 60 },
      };
      return Promise.resolve(message);
    },
    stream() {
      throw new Error("not used");
    },
  };
  return { seen, deps: { secret: SECRET, store, claude } };
}

const post = (secret: string | null = SECRET) =>
  new Request("https://fn.test/assistant-title", {
    method: "POST",
    headers: secret ? { [SECRET_HEADER]: secret } : {},
    body: "{}",
  });

Deno.test("refuses a request without the shared secret and claims nothing", async () => {
  const { seen, deps } = fakes({ jobs: [job(1, {})] });
  assertEquals((await handle(post(null), deps)).status, 401);
  assertEquals((await handle(post("wrong"), deps)).status, 401);
  assertEquals(seen.claims, 0);
  const get = new Request("https://fn.test/x", {
    headers: { [SECRET_HEADER]: SECRET },
  });
  assertEquals((await handle(get, deps)).status, 405);
});

Deno.test("without an API key it answers 503 before claiming", async () => {
  const { seen, deps } = fakes({ jobs: [job(1, {})] });
  const res = await handle(post(), { ...deps, claude: null });
  assertEquals(res.status, 503);
  assertEquals((await res.json()).error, "model_not_configured");
  assertEquals(seen.claims, 0);
});

Deno.test("names an image from its thumbnail and keeps the old title as the basis", async () => {
  const { seen, deps } = fakes({
    jobs: [job(1, { item: { type: "image", title: HEX }, image: IMAGE })],
  });
  const res = await handle(post(), deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    claimed: 1,
    done: 1,
    queued: 0,
    failed: 0,
  });
  assertEquals(seen.downloads, [IMAGE]);
  const params = seen.claude[0];
  assertEquals(params.model, "claude-haiku-5-5");
  assertEquals(
    (params.output_config as { effort: string }).effort,
    "low",
  );
  const content = (params.messages[0] as { content: Record<string, unknown>[] })
    .content;
  assertEquals(content[0].type, "image");
  assertEquals((content[0].source as Record<string, string>).data, "AQIDBA==");
  assertEquals(
    (content[0].source as Record<string, string>).media_type,
    "image/jpeg",
  );
  assert(String(content[1].text).includes(`Current title: ${HEX}`));
  assert(String(content[1].text).includes("Picture: attached"));
  assertEquals(params.temperature, undefined, "Claude keeps its default");
  const [j, done] = seen.completed[0];
  assertEquals(j.job_id, "job-1");
  assertEquals(done.title, "Ink Poem");
  assertEquals(done.basis, HEX);
  assertEquals(done.facts, {
    materials: ["ink on paper"],
    details: ["Signed", "Framed"],
  }, "a size the text does not state is dropped (H2)");
  assertEquals(done.meta?.picture_sent, true);
  assertEquals(done.meta?.prompt_version, PROMPT_VERSION);
  assertEquals(done.model, "claude-haiku-5-5");
  assertEquals(done.usage, {
    input_tokens: 800,
    output_tokens: 60,
    cost_usd: costUsd("claude-haiku-5-5", {
      input_tokens: 800,
      output_tokens: 60,
    }),
  });
});

Deno.test("a product without a picture is named from its text", async () => {
  const { seen, deps } = fakes({
    jobs: [job(2, {
      item: {
        type: "product",
        title: '13" Rainfall Shower System with Handheld, Brushed Nickel',
      },
      product: { shop: "Bath Depot" },
    })],
    answers: [{
      title: "rainfall shower system.",
      facts: {
        dimensions: "13 in",
        count: 1,
        materials: ["Brushed Nickel"],
        brand: "",
        details: ["Handheld sprayer"],
      },
    }],
  });
  await handle(post(), deps);
  assertEquals(seen.downloads, []);
  const content = (seen.claude[0].messages[0] as {
    content: Record<string, unknown>[];
  }).content;
  assertEquals(content.length, 1);
  assert(String(content[0].text).includes("Listing shop: Bath Depot"));
  const done = seen.completed[0][1];
  assertEquals(done.title, "Rainfall Shower System");
  assertEquals(done.facts, {
    dimensions: "13 in",
    materials: ["brushed nickel"],
    details: ["Handheld sprayer"],
  });
});

Deno.test("an unreadable picture falls back to the text on the last attempts", async () => {
  const { seen, deps } = fakes({
    jobs: [
      {
        ...job(3, {
          item: { type: "image", title: "ink poem by the door - 2" },
          image: IMAGE,
        }),
        attempts: PICTURE_ATTEMPTS,
      },
    ],
    bytes: null,
  });
  await handle(post(), deps);
  const content = (seen.claude[0].messages[0] as {
    content: { text: string }[];
  }).content;
  assertEquals(content.length, 1);
  assert(content[0].text.includes("Picture: none"));
  assertEquals(seen.completed.length, 1);
  assertEquals(seen.completed[0][1].meta?.picture_sent, false);
});

Deno.test("a 400 with a picture is tried once more without it", async () => {
  const { seen, deps } = fakes({
    jobs: [job(4, {
      item: { type: "image", title: '13" ink poem' },
      image: IMAGE,
    })],
    answers: [new ClaudeError(400, "bad image"), GOOD],
  });
  await handle(post(), deps);
  assertEquals(seen.claude.length, 2);
  const retry = (seen.claude[1].messages[0] as {
    content: { text: string }[];
  }).content;
  assertEquals(retry.length, 1);
  assert(retry[0].text.includes("Picture: none"), "the text says so too");
  assertEquals(seen.completed[0][1].title, "Ink Poem");
  assertEquals(seen.completed[0][1].meta?.picture_sent, false, "I6: logged");
});

Deno.test("an overloaded or unreachable model retries later with backoff", async () => {
  const { seen, deps } = fakes({
    jobs: [job(5, { item: { type: "image", title: "x" } })],
    answers: [new ClaudeError(529, "overloaded")],
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).queued, 1);
  assertEquals(seen.failed[0][1].retryable, true);
  assertEquals(seen.failed[0][1].error, "model_unavailable");
  assertEquals(seen.failed[0][1].usage, undefined);

  const net = fakes({
    jobs: [job(6, { item: { type: "image", title: "x" } })],
    answers: [new TypeError("connection reset")],
  });
  await handle(post(), net.deps);
  assertEquals(net.seen.failed[0][1].retryable, true);
});

Deno.test("an account out of credit retries later instead of failing the job", async () => {
  const body = JSON.stringify({
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "Your credit balance is too low to access the Anthropic API.",
    },
  });
  const { seen, deps } = fakes({
    jobs: [job(15, { item: { type: "product", title: "x" } })],
    answers: [new ClaudeError(400, body)],
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).queued, 1);
  assertEquals(seen.failed[0][1].retryable, true);
  assertEquals(seen.failed[0][1].error, "model_unavailable");
});

Deno.test("a refusal fails the job and logs what it cost", async () => {
  const { seen, deps } = fakes({
    jobs: [job(7, { item: { type: "image", title: "x" } })],
    stop: "refusal",
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).failed, 1);
  const failure = seen.failed[0][1];
  assertEquals(failure.error, "refused");
  assertEquals(failure.retryable, false);
  assertEquals(failure.usage?.input_tokens, 800);
});

Deno.test("an answer that does not match the schema is retried, with its cost logged", async () => {
  const { seen, deps } = fakes({
    jobs: [job(8, { item: { type: "image", title: "x" } })],
    answers: ["not json"],
  });
  await handle(post(), deps);
  assertEquals(seen.failed[0][1].error, "model_output_invalid");
  assertEquals(seen.failed[0][1].retryable, true);
  assertEquals(seen.failed[0][1].usage?.output_tokens, 60);
  assertEquals(seen.completed, []);
});

Deno.test("claims again after a full claim, and stops after a short one", async () => {
  const full = fakes({
    jobs: Array.from(
      { length: MAX_JOBS },
      (_, i) => job(20 + i, { item: { type: "image", title: "x" } }),
    ),
  });
  const res = await handle(post(), full.deps);
  assertEquals((await res.json()).done, MAX_JOBS);
  assertEquals(full.seen.claims, 2, "a second claim finds the queue empty");
  const short = fakes({
    jobs: [job(9, { item: { type: "image", title: "x" } })],
  });
  await handle(post(), short.deps);
  assertEquals(short.seen.claims, 1);
});

Deno.test("cleanTitle tidies case, quotes, spaces and trailing punctuation", () => {
  assertEquals(
    cleanTitle('  "brass   restroom sign."  '),
    "Brass Restroom Sign",
  );
  assertEquals(cleanTitle("Ink Poem"), "Ink Poem");
  assertEquals(cleanTitle("iPhone Stand"), "iPhone Stand");
  assertEquals(
    cleanTitle("Mid-century lamp of the 1960s"),
    "Mid-Century Lamp of the 1960s",
  );
  assertEquals(cleanTitle(""), null);
  assertEquals(cleanTitle("   "), null);
  assertEquals(cleanTitle(HEX), null, "a machine name is never a title");
  assertEquals(cleanTitle("x".repeat(81)), null);
});

Deno.test("validResult drops empty facts and keeps counts above one", () => {
  assertEquals(
    validResult({
      title: "Dining Chairs",
      facts: {
        dimensions: " ",
        count: 4,
        materials: [],
        brand: "Thonet",
        details: [""],
      },
    }),
    { title: "Dining Chairs", facts: { count: 4, brand: "Thonet" } },
  );
  assertEquals(
    validResult({
      title: "Lamp",
      facts: {
        dimensions: "",
        count: 1,
        materials: [],
        brand: "",
        details: [],
      },
    }),
    { title: "Lamp", facts: null },
  );
  assertEquals(validResult({ title: 3, facts: {} }), null);
  assertEquals(validResult(null), null);
});

Deno.test("a reply whose completion cannot be recorded is still logged, through ai_title_fail", async () => {
  const { seen, deps } = fakes({
    jobs: [job(30, { item: { type: "image", title: "x" } })],
    complete: () => Promise.reject(new Error("HTTP 503")),
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).queued, 1);
  const failure = seen.failed[0][1];
  assertEquals(failure.error, "record_failed");
  assertEquals(failure.retryable, true);
  assertEquals(failure.usage?.input_tokens, 800, "the paid reply is logged");
});

Deno.test("an output the server refuses fails the job without another paid try", async () => {
  const { seen, deps } = fakes({
    jobs: [job(31, { item: { type: "image", title: "x" } })],
    complete: () => Promise.resolve("invalid"),
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).failed, 1);
  const failure = seen.failed[0][1];
  assertEquals(failure.error, "output_refused");
  assertEquals(failure.retryable, false);
  assertEquals(
    failure.usage,
    undefined,
    "ai_title_complete already logged the call",
  );
});

Deno.test("a timed-out model call is retried later", async () => {
  const { seen, deps } = fakes({
    jobs: [job(32, { item: { type: "image", title: "x" } })],
    answers: [new DOMException("timed out", "TimeoutError")],
  });
  await handle(post(), deps);
  assertEquals(seen.failed[0][1].retryable, true);
  assertEquals(seen.failed[0][1].error, "model_unavailable");
});

Deno.test("a web page is named by its own name, in its own case, with a summary", async () => {
  const { seen, deps } = fakes({
    jobs: [job(9, {
      item: {
        type: "bookmark",
        title: "Same Energy | Visual Search Engine",
        source_url: "https://same.energy/",
        source_domain: "same.energy",
        source_description: "Same Energy is a visual search engine.",
      },
      image: { ...IMAGE, role: "preview" },
    })],
    answers: [{
      title: "same.energy",
      facts: {
        dimensions: "",
        count: 1,
        materials: [],
        brand: "",
        details: [],
        summary:
          "  A visual search engine that finds images   by how they look. ",
      },
    }],
  });
  await handle(post(), deps);
  assertEquals(seen.downloads.length, 1, "the share picture is sent");
  const content = (seen.claude[0].messages[0] as {
    content: Record<string, unknown>[];
  }).content;
  const text = String(content[content.length - 1].text);
  assert(text.includes("Kind: a web page"));
  assert(text.includes("Address: https://same.energy/"));
  const done = seen.completed[0][1];
  assertEquals(done.title, "same.energy", "a web page keeps its own case");
  assertEquals(done.facts, {
    summary: "A visual search engine that finds images by how they look.",
  });
  assertEquals(done.basis, "Same Energy | Visual Search Engine");
});

Deno.test("only web pages keep a summary and their own case", () => {
  const answer = {
    title: "react-window!",
    facts: { count: 1, summary: "React components for long lists." },
  };
  assertEquals(validResult(answer, "link"), {
    title: "react-window!",
    facts: { summary: "React components for long lists." },
  });
  assertEquals(validResult(answer, "image"), {
    title: "React-Window",
    facts: null,
  });
  assertEquals(cleanTitle("macOS Tahoe.", true), "macOS Tahoe");
  assertEquals(
    validResult({ title: "Linear", facts: { summary: "linear" } }, "bookmark"),
    { title: "Linear", facts: null },
    "a summary that only repeats the name is dropped",
  );
  const long = validResult({
    title: "X",
    facts: { summary: "word ".repeat(60) },
  }, "article");
  assert(String(long?.facts?.summary).length <= 160);
  assert(String(long?.facts?.summary).endsWith("…"));
});

Deno.test("an empty title with nothing to go on is final, with its cost logged", async () => {
  const { seen, deps } = fakes({
    jobs: [job(11, {
      item: { type: "image", title: HEX },
      image: IMAGE,
      previous_error: "empty_title",
    })],
    answers: [{ title: "", facts: {} }],
  });
  await handle(post(), deps);
  const text = (seen.claude[0].messages[0] as { content: { text?: string }[] })
    .content[1].text ?? "";
  assert(
    text.includes("Name what the picture shows."),
    "the second try asks for the picture",
  );
  assertEquals(seen.completed, []);
  assertEquals(seen.failed[0][1].error, "nothing_to_name");
  assertEquals(seen.failed[0][1].retryable, false);
  assert(seen.failed[0][1].usage);
});

Deno.test("the model in Deps is asked, and a provider's own cost is logged", async () => {
  const { seen, deps } = fakes({
    jobs: [job(12, { item: { type: "link", title: "x" } })],
  });
  const create = deps.claude.create.bind(deps.claude);
  deps.claude.create = async (params) => {
    const m = await create(params);
    return { ...m, usage: { ...m.usage, cost_usd: 0.000123 } };
  };
  await handle(post(), { ...deps, model: "deepseek/deepseek-v4.1-flash" });
  assertEquals(seen.claude[0].model, "deepseek/deepseek-v4.1-flash");
  assertEquals(seen.completed[0][1].model, "deepseek/deepseek-v4.1-flash");
  assertEquals(seen.completed[0][1].usage.cost_usd, 0.000123);
});

Deno.test("a summary keeps only its first sentence", () => {
  assertEquals(
    validResult({
      title: "Same Energy",
      facts: {
        summary:
          "A visual search engine for finding images by how they look. Hmm, that's too similar and makes no sense.",
      },
    }, "bookmark")?.facts,
    { summary: "A visual search engine for finding images by how they look." },
  );
  assertEquals(
    validResult({
      title: "Ramble",
      facts: { summary: "Talk to your watch, e.g. on a walk." },
    }, "link")
      ?.facts,
    { summary: "Talk to your watch, e.g. on a walk." },
  );
  // An initial is not the end of a sentence (hosted, 2026-11-12: "… head bust by L.N.").
  assertEquals(
    validResult({
      title: "Phrenology Head",
      facts: {
        summary:
          "A ceramic phrenology head bust by L.N. Fowler, sold at auction. Wait, check again.",
      },
    }, "link")?.facts,
    {
      summary:
        "A ceramic phrenology head bust by L.N. Fowler, sold at auction.",
    },
  );
  assertEquals(
    validResult({
      title: "Letters",
      facts: { summary: "Letters of J. R. R. Tolkien, collected by his son." },
    }, "link")?.facts,
    { summary: "Letters of J. R. R. Tolkien, collected by his son." },
  );
});

Deno.test("a web page drops the facts that belong to things", () => {
  assertEquals(
    validResult({
      title: "Same Energy",
      facts: {
        brand: "Same Energy",
        dimensions: "]",
        summary: "A visual search engine.",
      },
    }, "bookmark"),
    { title: "Same Energy", facts: { summary: "A visual search engine." } },
  );
});

// -- notes (WP-10.47) ---------------------------------------------------------------------------

const NOTE =
  "automated spotlights for place. project time. or clock. or spotlioght holywood signs when it hits a certain time";
const COLLECTIONS = [
  { id: "col-art", name: "Art Ideas", examples: ["Pen plotter portrait"] },
  { id: "col-apt", name: "Apartment" },
];
const NOTE_ANSWER = {
  title: "Automated Spotlights",
  facts: {
    dimensions: "",
    count: 1,
    materials: [],
    brand: "Hollywood",
    details: [],
    summary: "",
  },
  tags: ["Lighting", "#home automation", "lighting", "smart home", "extra"],
  collection: "col-apt",
  formatted:
    "Automated spotlights for the place.\n\n- Project the time, or a clock.\n- Or spotlight Hollywood signs when it hits a certain time.",
};

async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.test("a note gets a name, tags, a suggested collection and its text tidied", async () => {
  const { seen, deps } = fakes({
    jobs: [job(20, {
      item: { type: "note", note: NOTE, note_length: NOTE.length },
      tags: ["lighting", "idea"],
      collections: COLLECTIONS,
    })],
    answers: [NOTE_ANSWER],
  });
  await handle(post(), deps);
  const content = (seen.claude[0].messages[0] as {
    content: Record<string, unknown>[];
  }).content;
  const text = String(content[content.length - 1].text);
  assert(text.includes("Kind: a note the person wrote"));
  assert(text.includes(`"""\n${NOTE}\n"""`), "the whole note, set apart");
  assert(text.includes("Their tags: lighting, idea"));
  assert(text.includes("- col-art: Art Ideas (holds: Pen plotter portrait)"));
  const done = seen.completed[0][1];
  assertEquals(done.title, "Automated Spotlights");
  assertEquals(done.tags, ["lighting", "home automation", "smart home"]);
  assertEquals(done.facts, {
    collection_id: "col-apt",
    formatted: NOTE_ANSWER.formatted,
    formatted_from: await sha256Hex(NOTE),
  });
  assertEquals(done.basis, null);
});

Deno.test("a note with its own title keeps it", () => {
  const r = validResult(
    { ...NOTE_ANSWER, title: "Spotlights" },
    "note",
    { title: "AI lighting ambience", note: NOTE, collections: COLLECTIONS },
  );
  assertEquals(r?.title, "AI lighting ambience");
});

Deno.test("a note's collection must be one of the person's", () => {
  const r = validResult(
    { ...NOTE_ANSWER, collection: "col-made-up" },
    "note",
    { note: NOTE, collections: COLLECTIONS },
  );
  assertEquals(r?.facts?.collection_id, undefined);
});

Deno.test("a tidied note that loses words, images or links is not used", () => {
  const ctx = (note: string) => ({ note, collections: COLLECTIONS });
  const dropped = validResult(
    { ...NOTE_ANSWER, formatted: "Automated spotlights." },
    "note",
    ctx(NOTE),
  );
  assertEquals(dropped?.facts?.formatted, undefined, "words were dropped");
  const photo = "use dithering\n\n![Photo](saver-asset:01a1ce4d)";
  const lostImage = validResult(
    { ...NOTE_ANSWER, formatted: "Use dithering." },
    "note",
    ctx(photo),
  );
  assertEquals(lostImage?.facts?.formatted, undefined, "the image was lost");
  const kept = validResult(
    {
      ...NOTE_ANSWER,
      formatted: "Use dithering.\n\n![Photo](saver-asset:01a1ce4d)",
    },
    "note",
    ctx(photo),
  );
  assertEquals(
    kept?.facts?.formatted,
    "Use dithering.\n\n![Photo](saver-asset:01a1ce4d)",
  );
  const padded = validResult(
    {
      ...NOTE_ANSWER,
      formatted: NOTE +
        " This is a wonderful idea that would transform any living space beautifully.",
    },
    "note",
    ctx(NOTE),
  );
  assertEquals(padded?.facts?.formatted, undefined, "words were added");
  const same = validResult(
    { ...NOTE_ANSWER, formatted: `  ${NOTE} ` },
    "note",
    ctx(NOTE),
  );
  assertEquals(same?.facts?.formatted, undefined, "nothing changed");
  const cut = validResult(NOTE_ANSWER, "note", {
    ...ctx(NOTE),
    noteLength: 9000,
  });
  assertEquals(cut?.facts?.formatted, undefined, "the note was cut short");
});

Deno.test("only notes get tags, a collection or a tidied text", () => {
  const r = validResult(
    { ...GOOD, ...NOTE_ANSWER, title: "Ink Poem" },
    "image",
    {
      collections: COLLECTIONS,
    },
  );
  assertEquals(r?.tags, undefined);
  assertEquals(r?.facts?.collection_id, undefined);
  assertEquals(r?.facts?.formatted, undefined);
});

// -- review fixes (WP-10.47) -----------------------------------------------------------------

Deno.test("a short note keeps a tidy that fixes short-word typos", () => {
  const note = "call teh plumber, dont forget";
  const r = validResult(
    { ...NOTE_ANSWER, formatted: "Call the plumber, don't forget." },
    "note",
    { note, collections: COLLECTIONS },
  );
  assertEquals(r?.facts?.formatted, "Call the plumber, don't forget.");
});

Deno.test("only a quick note is tidied, and the tidy fits ai_facts", () => {
  const long = "word ".repeat(400).trim();
  assert(long.length > NOTE_FORMAT_MAX);
  assertEquals(
    safeFormat(long, `${long[0].toUpperCase()}${long.slice(1)}.`),
    null,
    "a long note is not tidied",
  );
  const cjk = "猫".repeat(1200);
  assertEquals(
    safeFormat(cjk, `${cjk}。`),
    null,
    "too many bytes for ai_facts",
  );
});

Deno.test("a long note asks for no tidy and gets room to answer", async () => {
  const long = "idea ".repeat(400).trim();
  const { seen, deps } = fakes({
    jobs: [
      job(30, { item: { type: "note", note: long, note_length: long.length } }),
    ],
    answers: [{ ...NOTE_ANSWER, formatted: "" }],
  });
  await handle(post(), deps);
  const content = (seen.claude[0].messages[0] as {
    content: Record<string, unknown>[];
  }).content;
  assert(
    String(content[content.length - 1].text).includes("leave formatted empty"),
  );
  assert(seen.claude[0].max_tokens >= 3000);
});

Deno.test("an answer cut off at max_tokens is not paid for again", async () => {
  const { seen, deps } = fakes({
    jobs: [job(31, { item: { type: "note", note: NOTE } })],
    answers: ['{"title": "Automated Spot'],
    stop: "max_tokens",
  });
  await handle(post(), deps);
  assertEquals(seen.failed[0][1].error, "output_cut");
  assertEquals(seen.failed[0][1].retryable, false);
});

Deno.test("a tag keeps the person's own spelling", () => {
  const r = validResult(
    { ...NOTE_ANSWER, tags: ["painting", "Lighting"] },
    "note",
    { note: NOTE, tags: ["Painting"], collections: COLLECTIONS },
  );
  assertEquals(r?.tags, ["Painting", "lighting"]);
});

Deno.test("a note's prompt leaves out what the person's switches turned off (0038)", () => {
  const base = {
    type: "note",
    title: null,
    source_title: null,
    source_domain: null,
    source_site_name: null,
    source_description: null,
    note: "paint the bathroom green",
    product: null,
    tags: ["home"],
    collections: [{ id: "c1", name: "Bathroom" }],
  };
  const all = userText(base);
  assert(all.includes("Their tags: home"));
  assert(all.includes("- c1: Bathroom"));
  const off = userText({
    ...base,
    want: { tags: false, collection: false, formatted: false },
  });
  assert(!off.includes("Their tags"));
  assert(!off.includes("Bathroom"));
  assert(off.includes("Leave tags empty."));
  assert(off.includes('Leave collection "".'));
  assert(off.includes("Leave formatted empty."));
});

// -- AI-title evaluation fixes (2026-11-13): H1-H16, I3-I6, R1-R3 ----------------------------------

const thing = (
  answer: Record<string, unknown>,
  source: Source,
  type = "product",
) => validResult(answer, type, { source });
const facts = (f: Record<string, unknown>) => ({
  dimensions: "",
  count: 1,
  materials: [],
  brand: "",
  details: [],
  summary: "",
  ...f,
});

Deno.test("H1: a count is kept only when the text states that many separate things", () => {
  const ask = (title: string, count: number) =>
    thing({ title: "Dish", facts: facts({ count }) }, {
      title,
      picture: true,
    })?.facts?.count;
  assertEquals(ask("Set of 4 Enamel Dishes", 4), 4);
  assertEquals(ask("Enamel Dishes, Set of Four", 4), 4, "a number word");
  assertEquals(ask("Pair of Wall Mirrors", 2), 2);
  assertEquals(ask("Tile Sampler (32)", 32), 32);
  assertEquals(ask('Dried Sun Palm Stems 17"', 17), undefined, "a size");
  assertEquals(ask("Three Tier Shelf", 3), undefined, "parts of one thing");
  assertEquals(ask("Set of 4 Enamel Dishes", 6), undefined, "another number");
  assertEquals(
    validResult({ title: "Dish", facts: facts({ count: 4 }) })?.facts?.count,
    4,
    "without the item's text, the answer is checked on its own",
  );
});

Deno.test("H2: dimensions are the text's own, never pixels", () => {
  const dims = (dimensions: string, title: string) =>
    thing({ title: "Print", facts: facts({ dimensions }) }, {
      title,
      picture: true,
    }, "image")?.facts?.dimensions;
  assertEquals(dims("736 × 1308 pixels", "x.jpg"), undefined);
  assertEquals(dims("Portrait orientation", "Print"), undefined);
  assertEquals(dims("25x20 in", 'Mirror 25"x19"'), undefined, "a changed size");
  assertEquals(dims("3.5x2.7 in", "(no subject)"), undefined, "from nowhere");
  assertEquals(dims("17 in", 'Palm Stems 17"'), "17 in");
  assertEquals(dims("21.5 x 9 in", "Sign 21,5 x 9"), "21.5 x 9 in");
});

Deno.test("H3: colours are details, not materials, and the thing is not its own material", () => {
  const r = thing({
    title: "Velvet Sofa",
    facts: facts({ materials: ["velvet", "Black", "light blue", "sofa"] }),
  }, { title: "Velvet sofa", picture: true });
  assertEquals(r?.facts?.materials, ["velvet"]);
  assertEquals(r?.facts?.details, ["Black", "Light blue"]);
});

Deno.test("H4: a brand must be named by the text, and is never the shop, site or a style", () => {
  const brand = (b: string, src: Source) =>
    thing({ title: "Mirror", facts: facts({ brand: b }) }, {
      picture: true,
      ...src,
    })?.facts?.brand;
  assertEquals(
    brand("B & H Auction", {
      title: "Butterfly mirror",
      product: { shop: "B&H Auction" },
    }),
    undefined,
  );
  assertEquals(
    brand("Pinterest", { title: "Mirror", source_site_name: "Pinterest" }),
    undefined,
  );
  assertEquals(
    brand("i.pinimg.com", { title: "Mirror", source_domain: "i.pinimg.com" }),
    undefined,
  );
  assertEquals(
    brand("Stilnovo style", { title: "Stilnovo style lamp" }),
    undefined,
  );
  assertEquals(
    brand("Slim Aarons", { title: "(no subject)" }),
    undefined,
    "not in the text",
  );
  assertEquals(
    brand("Zonli", {
      title: "Classic Floor Mattress",
      product: { variant: "Zonli Olive" },
    }),
    "Zonli",
  );
});

Deno.test("H5: details drop category paths, the note and the title, and are cut at a word", () => {
  const r = thing({
    title: "Wall Mirror",
    facts: facts({
      details: [
        "Category: Accessories > Mirrors",
        "Home > Decor > Mirrors",
        "use in hallway",
        "wall mirror",
        "A wide decorative frame with a marble-patterned inset and brass trim",
        "Beveled",
      ],
    }),
  }, { title: "Wall mirror", note: "Use in hallway", picture: true });
  const details = r?.facts?.details as string[];
  assertEquals(details.length, 2);
  assertEquals(details[1], "Beveled");
  assertEquals(
    details[0],
    "A wide decorative frame with a marble-patterned inset and…",
    "cut at a word, never mid-word",
  );
});

Deno.test("H6: a thing's name drops a leading brand and lot, auction, framed and signed", () => {
  assertEquals(
    thing({
      title: "Acroprint Time Clock",
      facts: facts({ brand: "Acroprint" }),
    }, {
      title: "Acroprint 125 time clock",
      picture: true,
    })?.title,
    "Time Clock",
  );
  assertEquals(
    thing({ title: "Framed Ink Poem", facts: facts({}) }, {
      title: "Signed & Framed Print",
      picture: true,
    }, "image")?.title,
    "Ink Poem",
  );
  assertEquals(
    thing({ title: "Camera and Clock Auction Lot", facts: facts({}) }, {
      title: "Lot 12: camera, clock",
      picture: true,
    }, "auction")?.title,
    "Camera and Clock",
  );
  assertEquals(
    thing({ title: "Sony Camcorder", facts: facts({ brand: "Sony" }) }, {
      title: "camcorder 1990",
      picture: true,
    })?.title,
    "Sony Camcorder",
    "a brand the text does not name is not taken as the brand",
  );
});

Deno.test("H7: a clean current title is kept, words unchanged, case fixed", () => {
  const named = (title: string, src: Source, type = "product") =>
    thing({ title, facts: facts({}) }, src, type)?.title;
  assertEquals(
    named("Metal Grid Shelf", {
      title: "METAL MESH SHELVING UNIT",
      picture: true,
    }),
    "Metal Mesh Shelving Unit",
  );
  assertEquals(
    named("Black Office Chair", {
      title: "Office chair with wheels",
      picture: true,
    }),
    "Office Chair with Wheels",
  );
  assertEquals(named("Ink Poem", { title: "peering" }), "Peering");
  assertEquals(
    named("Rainfall Shower System", {
      title: '13" Rainfall Shower',
      picture: true,
    }),
    "Rainfall Shower System",
    "a title with sizes is not clean",
  );
  assertEquals(
    named("Film Still", { title: "CinemaMonAmour", picture: true }, "image"),
    "Film Still",
    "an image with a picture is named from it",
  );
  assertEquals(
    named("Vintage Mandolin", {
      title: "Antique Black Wooden Music Stand",
      source_title: "Vintage Mandolin",
      picture: true,
    }, "auction"),
    "Vintage Mandolin",
    "titles from two pages: the picture decides (P4)",
  );
  for (
    const t of [
      "Pinterest",
      "Screenshot",
      "image.jpg",
      "Lot of bathroom contents",
      "decor - 2",
      "Mirror w/ Frame",
      "one two three four five six",
    ]
  ) {
    assertEquals(
      cleanCurrentTitle({ title: t, source_site_name: "Pinterest" }),
      null,
      t,
    );
  }
});

const WEB = (title: string, src: Source, type = "bookmark") =>
  validResult({ title, facts: facts({ summary: "" }) }, type, {
    source: src,
  })?.title;

Deno.test("H8: web titles lose site labels, owners, Pinterest boilerplate and capitals", () => {
  assertEquals(
    WEB("Color - Claude Code", {
      source_site_name: "Claude",
      source_domain: "claude.ai",
      source_url: "https://claude.ai/code/session_1",
    }),
    "Color",
  );
  assertEquals(
    WEB("Mural - Low Cost Open Source Wall Plotter", {
      source_domain: "getmural.me",
      source_url: "https://getmural.me/",
    }),
    "Mural",
  );
  assertEquals(
    WEB("The Biggest Bets Superinvestors Reported", {
      source_title: "The Biggest Bets Superinvestors Reported — Latticework",
      source_domain: "latticework-x.com",
      source_url: "https://latticework-x.com/",
    }),
    "Latticework",
    "a homepage is named by its site even when the model kept the headline",
  );
  assertEquals(
    WEB("HolyArrs/HolyArrs", {
      source_domain: "github.com",
      source_url: "https://github.com/HolyArrs/HolyArrs",
    }),
    "HolyArrs",
  );
  assertEquals(
    WEB("Pin on Furniture", {
      source_domain: "pinterest.com",
      source_url: "https://www.pinterest.com/pin/123/",
    }),
    "Furniture Pin",
  );
  assertEquals(
    WEB("OFFICE CHAIR WITH WHEELS", {
      source_domain: "zarahome.com",
      source_url: "https://www.zarahome.com/us/chair-p1.html",
    }),
    "Office Chair with Wheels",
  );
  assertEquals(
    WEB("Relighting Of Photographs", {
      source_title: "Relighting of Photographs",
      source_domain: "arxiv.org",
      source_url: "https://arxiv.org/abs/1",
    }, "article"),
    "Relighting of Photographs",
    "the page's own case comes back",
  );
  assertEquals(
    webTitle("react-window", { source_domain: "github.com" }),
    "react-window",
  );
  assertEquals(domainStem("www.bbc.co.uk"), "bbc");
  assertEquals(domainStem("i.pinimg.com"), "pinimg");
});

Deno.test("H9: a long headline is cut at a word, and an inch mark is not a quote", () => {
  const headline =
    "Adults With ADHD Are More Likely to Have Trouble Sleeping, and Researchers Think They Know Why Now";
  assert(headline.length > 80);
  const cut = cleanTitle(headline, true);
  assert(cut !== null && cut.length <= 80 && cut.endsWith("…"));
  assert(
    headline.startsWith(cut.slice(0, -1)),
    "cut at a word, nothing changed",
  );
  assertEquals(cleanTitle("x".repeat(301), true), null);
  assertEquals(cleanTitle(headline), null, "a thing's name is short");
  assertEquals(
    cleanTitle('L.N. Fowler Phrenology Head Figure 9"', true),
    'L.N. Fowler Phrenology Head Figure 9"',
  );
  assertEquals(cleanTitle('"Oak Bench"'), "Oak Bench");
  assertEquals(cleanTitle("“Oak Bench”"), "Oak Bench");
  assertEquals(cleanTitle("'Oak Bench"), "Oak Bench");
});

Deno.test("H10: a summary loses quotes escaped twice", () => {
  assertEquals(
    validResult({
      title: "Phrenology Head",
      facts: facts({ summary: 'A 9\\" phrenology head by L.N. Fowler.' }),
    }, "link")?.facts?.summary,
    'A 9" phrenology head by L.N. Fowler.',
  );
});

Deno.test("H11: a note's tags never name the kind of item, and its own collection is not suggested", () => {
  const r = validResult(
    {
      ...NOTE_ANSWER,
      tags: ["idea", "video ideas", "Notes", "holograms"],
      collection: "col-art",
    },
    "note",
    { note: NOTE, collections: COLLECTIONS, memberOf: ["col-art"] },
  );
  assertEquals(r?.tags, ["holograms"]);
  assertEquals(r?.facts?.collection_id, undefined);
  const elsewhere = validResult(
    { ...NOTE_ANSWER, collection: "col-apt" },
    "note",
    { note: NOTE, collections: COLLECTIONS, memberOf: ["col-art"] },
  );
  assertEquals(elsewhere?.facts?.collection_id, "col-apt");
});

Deno.test("H12: a short note's tidy may spell out shorthand, but keeps capitals", () => {
  assertEquals(
    safeFormat(
      "capture ppl trying not the laugh",
      "Capture people trying not to laugh.",
    ),
    "Capture people trying not to laugh.",
  );
  assertEquals(
    safeFormat("try PEN PLOT on oil", "Try pen plot on oil."),
    null,
    "a word in capitals was lowered",
  );
  assertEquals(
    safeFormat("try PEN PLOT on oil", "Try PEN PLOT on oil."),
    "Try PEN PLOT on oil.",
  );
  assertEquals(
    safeFormat("a b c d e f", "A."),
    null,
    "more than one word lost",
  );
});

Deno.test("H13: with no picture, a name the text does not support is not used", async () => {
  const { seen, deps } = fakes({
    jobs: [job(40, {
      item: {
        type: "product",
        title: "song 4 u - the wind keeps peering",
        source_site_name: "Pinterest",
      },
    })],
    answers: [{ title: "Ink Poem", facts: facts({}) }],
  });
  await handle(post(), deps);
  assertEquals(seen.completed, []);
  const failure = seen.failed[0][1];
  assertEquals(failure.error, "nothing_to_name");
  assertEquals(failure.retryable, false);
  assertEquals(failure.meta?.reason, "title_not_in_text");
  assert(failure.usage, "the paid call is logged");
  assertEquals(
    thing({ title: "Hidden Jewellery Storage", facts: facts({}) }, {
      title: "Hidden storage for jewelry!!",
    }, "image")?.title,
    "Hidden Storage for Jewelry",
    "the clean current title (H7) when there is no picture",
  );
  assertEquals(
    thing({ title: "Jewellery Cabinet", facts: facts({}) }, {
      title: "7 hidden storage ideas for jewelry",
    }, "image")?.title,
    "Jewellery Cabinet",
    "a name that shares a word with the text",
  );
});

Deno.test("H14: an empty title is retried once when there is a picture or a telling text", async () => {
  const image = fakes({
    jobs: [job(41, { item: { type: "image", title: HEX }, image: IMAGE })],
    answers: [{ title: "", facts: facts({}) }],
  });
  await handle(post(), image.deps);
  assertEquals(image.seen.failed[0][1].error, "empty_title");
  assertEquals(image.seen.failed[0][1].retryable, true);
  assert(image.seen.failed[0][1].usage);

  const web = fakes({
    jobs: [job(42, {
      item: {
        type: "bookmark",
        title: "Pin on Gallary",
        source_domain: "pinterest.com",
        source_url: "https://www.pinterest.com/pin/1/",
        note: "stained glass",
        board: "Gallary",
      },
    })],
    answers: [{ title: "", facts: facts({}) }],
  });
  await handle(post(), web.deps);
  assertEquals(web.seen.completed, [], "a board label is not the pin's name");
  assertEquals(web.seen.failed[0][1].error, "empty_title");
  assertEquals(web.seen.failed[0][1].retryable, true, "the note tells");

  const page = fakes({
    jobs: [job(49, {
      item: {
        type: "article",
        title: "Relighting of Photographs - arXiv",
        source_domain: "arxiv.org",
        source_url: "https://arxiv.org/abs/1",
      },
    })],
    answers: [{ title: "", facts: facts({}) }],
  });
  await handle(post(), page.deps);
  assertEquals(
    page.seen.completed[0][1].title,
    "Relighting of Photographs",
    "a web page falls back to its own title",
  );

  // Before 0042 the claim sends no previous_error: the attempt count caps the retry.
  const second = fakes({
    jobs: [{
      ...job(50, { item: { type: "image", title: HEX }, image: IMAGE }),
      attempts: 2,
    }],
    answers: [{ title: "", facts: facts({}) }],
  });
  await handle(post(), second.deps);
  assertEquals(second.seen.failed[0][1].error, "nothing_to_name");
  assertEquals(second.seen.failed[0][1].retryable, false, "no third paid try");
});

Deno.test("H15: no picture and no telling text: no model call", async () => {
  const { seen, deps } = fakes({
    jobs: [
      job(43, {
        item: {
          type: "product",
          title: "Pinterest",
          source_site_name: "Pinterest",
        },
      }),
      job(44, {
        item: {
          type: "product",
          title: "Pin on Guardado rápido",
          source_domain: "pinterest.com",
          board: "Guardado rápido",
        },
      }),
      job(45, { item: { type: "image", title: HEX } }),
    ],
  });
  const res = await handle(post(), deps);
  assertEquals((await res.json()).failed, 3);
  assertEquals(seen.claude.length, 0);
  for (const [, f] of seen.failed) {
    assertEquals(f.error, "nothing_to_name");
    assertEquals(f.retryable, false);
    assertEquals(f.usage, undefined, "nothing was paid for");
  }
});

Deno.test("H16: an invalid answer is asked for twice at most, and its reason is logged", async () => {
  const first = fakes({
    jobs: [job(46, { item: { type: "image", title: "x" }, image: IMAGE })],
    answers: [{ title: "word ".repeat(20), facts: facts({}) }],
  });
  await handle(post(), first.deps);
  assertEquals(first.seen.failed[0][1].error, "model_output_invalid");
  assertEquals(first.seen.failed[0][1].retryable, true);
  assertEquals(first.seen.failed[0][1].meta?.reason, "title_too_long");

  const second = fakes({
    jobs: [{
      ...job(47, { item: { type: "image", title: "x" }, image: IMAGE }),
      attempts: 2,
    }],
    answers: ["{not json"],
  });
  await handle(post(), second.deps);
  assertEquals(second.seen.failed[0][1].retryable, false, "no third paid try");
  assertEquals(second.seen.failed[0][1].meta?.reason, "json_parse");

  const machine = fakes({
    jobs: [job(48, { item: { type: "image", title: "x" }, image: IMAGE })],
    answers: [{ title: HEX, facts: facts({}) }],
  });
  await handle(post(), machine.deps);
  assertEquals(machine.seen.failed[0][1].meta?.reason, "machine_name");
});

Deno.test("R1-R3: a cheap model is asked at temperature 0.2; latency, host and prompt version are logged", async () => {
  let t = 1000;
  const { seen, deps } = fakes({
    jobs: [job(49, { item: { type: "image", title: "x" }, image: IMAGE })],
  });
  const create = deps.claude.create.bind(deps.claude);
  deps.claude.create = async (params) => {
    const m = await create(params);
    t += 250;
    return { ...m, provider: "Reka", usage: { ...m.usage, cost_usd: 0.00017 } };
  };
  await handle(post(), {
    ...deps,
    model: "deepseek/deepseek-v4.1-flash",
    now: () => t,
  });
  assertEquals(seen.claude[0].temperature, TEMPERATURE);
  const done = seen.completed[0][1];
  assertEquals(done.usage.cost_usd, 0.00017, "not rounded to 4 places");
  assertEquals(done.meta, {
    latency_ms: 250,
    provider: "Reka",
    prompt_version: PROMPT_VERSION,
    picture_sent: true,
  });
});

Deno.test("userText: the note's fence cannot be closed by the note", () => {
  const note = 'she said """stop""" and "" left';
  assertEquals(fenceFor(note), '""""');
  assertEquals(fenceFor("plain"), '"""');
  const text = userText({
    type: "note",
    title: null,
    source_title: null,
    source_domain: null,
    source_site_name: null,
    source_description: null,
    note,
    product: null,
  });
  assert(text.includes(`Note:\n""""\n${note}\n""""`));
});

Deno.test("userText: picture, Pinterest board, disagreeing titles, collections already in, and a retry", () => {
  const base = {
    type: "auction",
    title: "Antique Black Wooden Music Stand",
    source_title: "Vintage Mandolin",
    source_domain: "bid.wattsara.com",
    source_site_name: null,
    source_description: null,
    note: null,
    product: null,
  };
  const lot = userText({ ...base, picture: true });
  assert(lot.includes("Picture: attached"));
  assert(lot.includes("they came from different pages"));
  assert(
    !userText({ ...base, source_title: "Wooden music stand" }).includes(
      "different pages",
    ),
  );
  assert(!userText(base).includes("Picture:"), "unknown: not said");
  assert(
    titlesDisagree("Vintage Camcorder", "Assortment of VHS, Cassette, & DVDs"),
  );
  assert(!titlesDisagree("Hidden storage for jewellery", "Jewelry storage"));

  const pin = userText({
    ...base,
    type: "bookmark",
    title: "Pin on Furniture",
    source_title: null,
    source_domain: "pinterest.com",
    board: "Furniture",
    picture: false,
    retry_empty: true,
  });
  assert(pin.includes("Current title: (none)"));
  assert(pin.includes("Pinterest board: Furniture"));
  assert(pin.includes("Picture: none"));
  assert(pin.includes("Name what the text says the thing is."));

  const note = userText({
    ...base,
    type: "note",
    title: null,
    source_title: null,
    note: "circular trim around ceiling lights",
    collections: COLLECTIONS,
    member_of: ["col-art"],
  });
  assert(note.includes("Already in: Art Ideas"));

  const viewer = userText({
    ...base,
    type: "image",
    title: `${HEX} (JPEG Image, 736 × 1308 pixels) — Scaled (92%)`,
    source_title: null,
  });
  assert(viewer.includes(`Current title: ${HEX}\n`), "I1: no pixel size");
  assert(!viewer.includes("pixels"));
});

// -- review fixes of the evaluation work (2026-11-13) --------------------------------------------

const lone = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    s,
  );

Deno.test("a cut never splits an emoji in two", () => {
  const title = cleanTitle("A".repeat(78) + "😀 more words here", true);
  assert(title !== null && title.length <= 80 && !lone(title), title ?? "");
  const r = thing({
    title: "Mirror",
    facts: facts({ details: ["B".repeat(56) + "😀 tail"] }),
  }, { title: "Mirror", picture: true });
  const detail = (r?.facts?.details as string[])[0];
  assert(detail.endsWith("…") && !lone(detail), detail);
  const s = validResult({
    title: "Page",
    facts: facts({ summary: "C".repeat(158) + "😀 and more" }),
  }, "bookmark")?.facts?.summary as string;
  assert(s.endsWith("…") && !lone(s), s);
});

Deno.test("a lone surrogate in the model's answer is made valid before it is stored", async () => {
  const { seen, deps } = fakes({
    jobs: [job(60, { item: { type: "image", title: HEX }, image: IMAGE })],
    answers: ['{"title":"Smile \\ud83d Print","facts":{}}'],
  });
  await handle(post(), deps);
  const title = seen.completed[0][1].title;
  assert(!lone(title), title);
});

Deno.test("a picture that did not download is waited for when it is all there is", async () => {
  const { seen, deps } = fakes({
    jobs: [job(61, { item: { type: "image", title: HEX }, image: IMAGE })],
    bytes: null,
  });
  await handle(post(), deps);
  assertEquals(seen.claude.length, 0, "nothing is paid for");
  assertEquals(seen.failed[0][1].error, "image_unavailable");
  assertEquals(seen.failed[0][1].retryable, true);

  const big = fakes({
    jobs: [job(62, {
      item: { type: "image", title: HEX },
      image: { ...IMAGE, bytes: 5 * 1024 * 1024 },
    })],
    bytes: null,
  });
  await handle(post(), big.deps);
  assertEquals(
    big.seen.failed[0][1].error,
    "nothing_to_name",
    "too large: final",
  );
});

Deno.test("a lost picture is waited for even when there is a caption; after that the text is used", async () => {
  const captioned = {
    item: { type: "image", title: "A Subreddit for clay sculpting" },
    image: IMAGE,
  };
  const first = fakes({ jobs: [job(63, captioned)], bytes: null });
  await handle(post(), first.deps);
  assertEquals(first.seen.claude.length, 0, "not named from its caption");
  assertEquals(first.seen.failed[0][1].error, "image_unavailable");
  const last = fakes({
    jobs: [{ ...job(64, captioned), attempts: PICTURE_ATTEMPTS }],
    bytes: null,
    answers: ['{"title":"Clay Sculpture","facts":{}}'],
  });
  await handle(post(), last.deps);
  assertEquals(
    last.seen.claude.length,
    1,
    "the last attempts go on with the text",
  );
});

Deno.test("H4: a first-party shop's own name is its brand; marketplaces and styles are not", () => {
  const brand = (b: string, src: Source) =>
    thing({ title: "Bookshelf", facts: facts({ brand: b }) }, {
      picture: true,
      ...src,
    })?.facts?.brand;
  assertEquals(
    brand("CB2", {
      title: "CB2 Stack Bookshelf",
      source_site_name: "CB2",
      source_domain: "cb2.com",
      product: { shop: "CB2" },
    }),
    "CB2",
  );
  assertEquals(
    brand("Crate & Barrel", {
      title: "Wren Bookshelf",
      source_domain: "crateandbarrel.com",
      product: { shop: "Crate & Barrel" },
    }),
    "Crate & Barrel",
  );
  assertEquals(
    brand("Amazon", {
      title: "Bookshelf",
      source_domain: "amazon.com",
      product: { shop: "Amazon" },
    }),
    undefined,
  );
  const teak = thing(
    {
      title: "Danish Modern Teak Bookshelves",
      facts: facts({ brand: "Danish Modern" }),
    },
    { title: "Danish Modern teak bookshelves lot", picture: true },
    "auction",
  );
  assertEquals(teak?.facts?.brand, undefined, "a style is not a maker");
});

Deno.test("H3: gold and silver are materials, and a material that names the thing stays", () => {
  const mats = (title: string, materials: string[]) =>
    thing({ title, facts: facts({ materials }) }, {
      title,
      picture: true,
    })?.facts?.materials;
  assertEquals(mats("Silver Teapot", ["silver"]), ["silver"]);
  const lamp = thing({
    title: "Brass Arc Floor Lamp",
    facts: facts({ materials: ["brass", "glass", "gold"] }),
  }, {
    title: "Moon Brass Arc Floor Lamp with Glass Shade",
    product: { variant: "Gold" },
    picture: true,
  });
  assertEquals(lamp?.facts?.materials, ["brass", "glass"]);
  assertEquals(lamp?.facts?.details, ["Gold"], "a gold finish is a colour");
  assertEquals(
    thing({ title: "Ring", facts: facts({ materials: ["gold"] }) }, {
      title: "14k gold ring",
      picture: true,
    })?.facts?.materials,
    ["gold"],
  );
  assertEquals(mats("Wine Glass", ["glass"]), ["glass"]);
  assertEquals(mats("Stained Glass", ["glass", "lead"]), ["glass", "lead"]);
  assertEquals(mats("Velvet Sofa", ["velvet", "sofa"]), ["velvet"]);
});

Deno.test("H7: page labels, colours and a bare brand are not a clean title", () => {
  for (
    const t of [
      "Sold Out",
      "New Arrivals",
      "Product Details",
      "Black",
      "Cold Springs Gallery",
    ]
  ) {
    assertEquals(cleanCurrentTitle({ title: t }), null, t);
  }
  assertEquals(
    thing({ title: "Wall Clock", facts: facts({ brand: "Swisselite" }) }, {
      title: "SWISSELITE",
      source_title: "SWISSELITE wall clock",
      picture: true,
    })?.title,
    "Wall Clock",
    "a bare brand",
  );
  assertEquals(
    thing({ title: "Floor Lamp", facts: facts({}) }, {
      title: "Malta",
      source_title: "Shop the look",
      picture: true,
    })?.title,
    "Floor Lamp",
    "with a picture, a product's title must name what was seen or the page",
  );
  assertEquals(
    thing({ title: "Floor Lamp", facts: facts({}) }, { title: "Malta" })
      ?.title,
    "Malta",
    "without a picture, the current title stands",
  );
});

Deno.test("H8: a title that starts with the site's name keeps its words", () => {
  assertEquals(
    WEB("iPhone 17 Pro - Apple Watch Compatibility", {
      source_domain: "apple.com",
      source_url: "https://www.apple.com/iphone-17-pro/",
    }, "article"),
    "iPhone 17 Pro - Apple Watch Compatibility",
  );
  assertEquals(
    WEB("Modern Prints - Artists We Love", {
      source_domain: "art.com",
      source_url: "https://www.art.com/modern-prints/",
    }, "article"),
    "Modern Prints - Artists We Love",
  );
  assertEquals(
    WEB("Linen Throw - Zara Home United States of America", {
      source_domain: "zarahome.com",
      source_url: "https://www.zarahome.com/us/linen-throw-p1.html",
    }),
    "Linen Throw",
  );
  assertEquals(
    WEB("Bands - Apple Store Online", {
      source_domain: "apple.com",
      source_url: "https://www.apple.com/shop/watch/bands",
    }),
    "Bands",
  );
});

Deno.test("H9: a web title is cut only after its site label is off", () => {
  const own =
    "Learning Photographic Intrinsic Decomposition with Implicit Neural Fields";
  const long = `${own} – Yağız Aksoy`;
  assert(long.length > 80 && own.length <= 80);
  assertEquals(
    WEB(long, {
      source_site_name: "Yağız Aksoy",
      source_domain: "yaksoy.github.io",
      source_url: "https://yaksoy.github.io/intrinsic/",
    }, "article"),
    own,
  );
  const cut = validResult(
    { title: "word ".repeat(30), facts: facts({}) },
    "bookmark",
  )
    ?.title;
  assert(
    cut !== undefined && cut.length <= 80,
    "cut without the item's text too",
  );
});

Deno.test("H8: a Pinterest board is a readable name", () => {
  assertEquals(
    WEB("Pin on references for drawing !", {
      title: "Pin on references for drawing !",
      source_domain: "pinterest.com",
      source_url: "https://www.pinterest.com/pin/1/",
    }),
    "References for Drawing Pin",
  );
});

Deno.test("a numbered picture's file name is no name", () => {
  for (
    const name of ["40280854.jpeg", "IMG_2041.HEIC", "PXL_20260101_120000.jpg"]
  ) {
    assertEquals(cleanTitle(name), null, name);
  }
  assertEquals(cleanTitle("Walnut 2024"), "Walnut 2024");
});

Deno.test("a job whose features are all switched off is not paid for", async () => {
  const off = fakes({
    jobs: [
      job(70, {
        item: { type: "image", title: "Brass lamp" },
        image: IMAGE,
        want: { title: false },
      }),
      job(71, {
        item: { type: "note", note: "paint the bathroom green" },
        want: {
          title: false,
          tags: false,
          collection: false,
          formatted: false,
        },
      }),
    ],
  });
  await handle(post(), off.deps);
  assertEquals(off.seen.claude.length, 0);
  assertEquals(off.seen.failed.map((f) => [f[1].error, f[1].retryable]), [
    ["feature_off", false],
    ["feature_off", false],
  ]);
  const tagsOnly = fakes({
    jobs: [job(72, {
      item: { type: "note", note: "paint the bathroom green" },
      want: { title: false, tags: true, collection: false, formatted: false },
    })],
    answers: ['{"title":"","facts":{},"tags":["painting"]}'],
  });
  await handle(post(), tagsOnly.deps);
  assertEquals(
    tagsOnly.seen.claude.length,
    1,
    "a note with tags still on is asked",
  );
});

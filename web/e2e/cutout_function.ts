// The hosted cut-out for e2e (WP-10.63, ADR-0021 §2): the real `cutout` Edge Function
// (supabase/functions/cutout/index.ts) served by Deno on this machine, talking to the local stack
// with the caller's JWT (polish_cutout_begin_mine and _end_mine run for real), and a stub of fal
// in its place (FAL_BASE_URL): it never calls fal.ai. The stub answers BiRefNet v2's request the
// way fal does with sync_mode and mask_only, with an 8-bit greyscale PNG (colour type 0, at the
// posted picture's size; the function accepts nothing else) of the picture's non-white pixels
// (the threshold of the old tiny test segmenter), so a product on a white backdrop cuts out as it
// would.
//
// Why Deno on the host and not `supabase functions serve`: the local stack runs no Edge runtime
// (no suite needs it; docs/dev-plan/21), and starting one in e2e would restart the shared stack's
// gateway routes and need the stub reachable from Docker. The web e2e build sends its Edge
// Function calls here instead (SAVER_FUNCTIONS_URL, harness.ts; the CSP allows this origin).
// Test code only.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { loadStack } from '@saver/extension/blob/test-stack';
import { FUNCTIONS_PORT, FUNCTIONS_URL, ORIGIN } from './ports';

/**
 * Where the e2e build calls its Edge Functions (harness.ts bakes it into the build): this run's
 * own port, from E2E_PORT (ports.ts). It was 5176 for every run, so two runs side by side
 * collided there (round 2, 2026-11-29).
 */
export const CUTOUT_FUNCTION_PORT = FUNCTIONS_PORT;
export { FUNCTIONS_URL };
const FUNCTION = new URL('../../supabase/functions/cutout/index.ts', import.meta.url);
/** The function's CORS list, ALLOWED_ORIGINS (it shares link-preview's). */
const ORIGINS = new URL('../../supabase/functions/link-preview/handler.ts', import.meta.url);
/** The stub's key: the function sends it, the stub checks it (never a real key). */
const STUB_KEY = 'e2e-fal-stub';
/** A pixel differs from the white backdrop by more than this (largest channel difference). */
const THRESHOLD = 24;

export interface FalCall {
  path: string;
  authorization: string | null;
  storeIo: string | null;
  lifecycle: string | null;
  /** The request body without the picture. */
  body: Record<string, unknown>;
  /** The picture's media type and size. */
  image: { mime: string; width: number; height: number } | null;
}

export interface FalStub {
  url: string;
  calls: FalCall[];
  /** The next answers' HTTP status (200 by default). */
  status: number;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** An 8-bit greyscale PNG (colour type 0), what fal's mask_only returns and the function checks. */
function greyPng(width: number, height: number, grey: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    raw.set(grey.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The grey mask PNG of a picture's non-white pixels, as a data URI, and the picture's size. */
async function maskOf(dataUri: string): Promise<{ uri: string; width: number; height: number }> {
  const comma = dataUri.indexOf(',');
  const img = await loadImage(Buffer.from(dataUri.slice(comma + 1), 'base64'));
  const ctx = createCanvas(img.width, img.height).getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  const grey = new Uint8Array(img.width * img.height);
  for (let i = 0; i < grey.length; i++) {
    const diff = Math.max(255 - d[i * 4], 255 - d[i * 4 + 1], 255 - d[i * 4 + 2]);
    grey[i] = diff > THRESHOLD ? 255 : 0;
  }
  const png = greyPng(img.width, img.height, grey);
  return {
    uri: `data:image/png;base64,${png.toString('base64')}`,
    width: img.width,
    height: img.height,
  };
}

/** The stub of fal.ai's sync endpoint, on a free port of this machine. */
export async function startFalStub(): Promise<FalStub> {
  const calls: FalCall[] = [];
  const stub = { calls, status: 200 } as FalStub;
  const server: Server = createServer((req, res) => {
    void (async () => {
      const text = await readBody(req);
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // Recorded as an empty body; the answer below is 422.
      }
      const imageUrl = typeof body.image_url === 'string' ? body.image_url : '';
      const rest = { ...body };
      delete rest.image_url;
      const call: FalCall = {
        path: req.url ?? '',
        authorization: req.headers.authorization ?? null,
        storeIo: (req.headers['x-fal-store-io'] as string | undefined) ?? null,
        lifecycle: (req.headers['x-fal-object-lifecycle-preference'] as string | undefined) ?? null,
        body: rest,
        image: null,
      };
      calls.push(call);
      if (req.headers.authorization !== `Key ${STUB_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ detail: 'bad key' }));
      }
      const m = /^data:(image\/[a-z]+);base64,/.exec(imageUrl);
      if (!m) {
        res.writeHead(422, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ detail: [{ type: 'image_load_error', msg: 'no image' }] }));
      }
      const mask = await maskOf(imageUrl);
      call.image = { mime: m[1], width: mask.width, height: mask.height };
      if (stub.status !== 200) {
        res.writeHead(stub.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ detail: 'stub failure' }));
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-fal-request-id': `stub-${calls.length}`,
        'x-fal-billable-units': '1',
      });
      res.end(
        JSON.stringify({
          image: {
            url: mask.uri,
            content_type: 'image/png',
            file_name: 'mask.png',
            width: mask.width,
            height: mask.height,
          },
          mask_image: null,
        }),
      );
    })().catch((e: unknown) => {
      // The stub's own failure, said in its answer (the test prints the function's log).
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: `stub error: ${String(e)}` }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fal stub: no port');
  stub.url = `http://127.0.0.1:${address.port}`;
  stub.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return stub;
}

export interface CutoutFunction {
  /** What Deno printed (stdout and stderr), for a failing test. */
  log: string[];
  close(): Promise<void>;
}

/**
 * The module Deno runs: the function's entry point (index.ts), with `origin` among its allowed
 * origins. Its own list has the default e2e origin (http://localhost:5175) and no other local one,
 * so a run on its own port (E2E_PORT, ports.ts) had every call refused by CORS: the tab showed
 * "Cut-outs paused" and fal was never called (2026-11-29). Written at run time, as it is Deno code.
 */
function entryFor(origin: string): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'saver-cutout-'));
  const file = join(dir, 'entry.ts');
  writeFileSync(
    file,
    [
      `import { ALLOWED_ORIGINS } from ${JSON.stringify(ORIGINS.href)};`,
      `ALLOWED_ORIGINS.add(${JSON.stringify(origin)});`,
      `await import(${JSON.stringify(FUNCTION.href)});`,
      '',
    ].join('\n'),
  );
  return { dir, file };
}

/**
 * Serves supabase/functions/cutout with Deno at FUNCTIONS_URL, fal pointed at `falUrl`, for the
 * library served at `origin`: this run's ORIGIN by default, so the CORS list keeps in step with
 * E2E_PORT as the port does.
 */
export async function startCutoutFunction(
  falUrl: string,
  origin: string = ORIGIN,
): Promise<CutoutFunction> {
  const stack = loadStack();
  const log: string[] = [];
  // Only what the function reads: never the developer's environment (FAL_KEY stays out).
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    SUPABASE_URL: stack.url,
    SUPABASE_ANON_KEY: stack.anonKey,
    FAL_KEY: STUB_KEY,
    FAL_BASE_URL: falUrl,
    DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${CUTOUT_FUNCTION_PORT}`,
    NO_COLOR: '1',
  };
  if (process.env.DENO_DIR) env.DENO_DIR = process.env.DENO_DIR;
  const entry = entryFor(origin);
  const child: ChildProcess = spawn(
    'deno',
    ['run', '--quiet', '--allow-net', '--allow-env', '--allow-read', '--no-prompt', entry.file],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout?.on('data', (b: Buffer) => log.push(b.toString()));
  child.stderr?.on('data', (b: Buffer) => log.push(b.toString()));
  let exited = false;
  child.on('exit', () => {
    exited = true;
    rmSync(entry.dir, { recursive: true, force: true });
  });
  const deadline = Date.now() + 60_000;
  let allowed: string | null;
  for (;;) {
    if (exited) throw new Error(`cutout function exited:\n${log.join('')}`);
    try {
      const res = await fetch(`${FUNCTIONS_URL}/cutout`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      });
      await res.body?.cancel();
      allowed = res.headers.get('access-control-allow-origin');
      break;
    } catch {
      if (Date.now() > deadline) throw new Error(`cutout function did not start:\n${log.join('')}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const close = () =>
    new Promise<void>((resolve) => {
      if (exited) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
    });
  // A refused preflight fails here, by name, not as a test that waits for cut-outs that never come.
  if (allowed !== origin) {
    await close();
    throw new Error(`cutout function refuses ${origin} (CORS):\n${log.join('')}`);
  }
  return { log, close };
}

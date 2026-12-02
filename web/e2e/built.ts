// A build's own headers, and `make web-local`'s server. No imports beyond Node and Vite, so Node
// runs this file as it is (`node e2e/built.ts <dir>`). Test code only.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The headers a build in `dir` wrote (its _headers). Vite's preview serves web/dist's
 * (vite.config.ts), so a build in a folder of its own would run under another build's CSP: one
 * without its SAVER_FUNCTIONS_URL blocked every call to the local cutout function (2026-11-29).
 */
export function builtHeaders(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(join(dir, '_headers'), 'utf8').split('\n')) {
    const m = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/**
 * `make web-local`: serves the build in `dir` with its own headers on WEB_LOCAL_PORT (ports.ts),
 * apart from the e2e runs' port and web/dist (round 2, 2026-11-29).
 */
async function serve(dir: string, port: number) {
  const { preview } = await import('vite');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await preview({
    root,
    mode: 'e2e',
    build: { outDir: dir },
    preview: { port, strictPort: true, host: 'localhost', headers: builtHeaders(dir) },
  });
  server.printUrls();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, port] = process.argv.slice(2);
  if (!dir || !port) throw new Error('usage: node e2e/built.ts <build folder> <port>');
  await serve(resolve(dir), Number(port));
}

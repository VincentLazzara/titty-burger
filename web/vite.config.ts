// Builds the web library (ADR-0012) into dist/: a static single-page app with no inline scripts,
// so its CSP can be `script-src 'self'`. The Supabase URL and anon key come from
// SAVER_SUPABASE_URL and SAVER_SUPABASE_ANON_KEY, then .env.local in the repository root, else the
// local stack (`supabase status -o env`), as for the extension (extension/vite.config.ts).
//
// The build writes dist/_headers (Cloudflare Pages) with the CSP for that Supabase origin; `vite
// preview` serves the same headers, so the e2e tests run under the CSP.
//
// The service worker (WP-10.28, ADR-0015 §6) is built after the app into an unhashed dist/sw.js, as
// one classic script (serviceWorker below), so it registers in every browser at the site's root;
// it has no fetch handler, and the CSP needs no change (`worker-src 'self'`). The dev server builds
// none and main.tsx registers it in production builds only.
//
// Cut-outs (WP-10.18; WP-10.63, ADR-0021 §2) run hosted, through the `cutout` Edge Function: the
// site serves no model. `--mode e2e` starts with cut-outs off (__CUTOUTS_DEFAULT__), and
// SAVER_FUNCTIONS_URL (the e2e harness sets it) points the library's Edge Function calls at
// another address, which the CSP then allows too (the e2e cutout function on the test machine).
//
// "Make Bench project" (WP-10.69) posts to Bench at VITE_BENCH_URL (default
// https://bench.bench-hub.workers.dev, core/bench.ts): __BENCH_URL__, and its origin in the CSP's
// connect-src.
import { cpSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, defineConfig, type Plugin } from 'vite';
import { settings } from '../extension/vite.config';
import { DEFAULT_BENCH_URL } from './src/core/bench';
import { securityHeaders } from './src/lib/headers';

const PORT = 5174;

function headersFile(headers: Record<string, string>): Plugin {
  return {
    name: 'saver-web-headers',
    apply: 'build',
    generateBundle() {
      const lines = Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`);
      this.emitFile({ type: 'asset', fileName: '_headers', source: `/*\n${lines.join('\n')}\n` });
    },
  };
}

/**
 * Excalidraw's fonts (WP-10.16, ADR-0013 §3): the CSP allows fonts only from the site, so they are
 * served at /excalidraw-assets/fonts/, where EXCALIDRAW_ASSET_PATH points
 * (src/ui/page/board/asset_path.ts). The build copies them from the installed package into dist/
 * (so they always match its version); the dev server reads them from the package.
 */
function excalidrawAssets(): Plugin {
  const fonts = fileURLToPath(
    new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts', import.meta.url),
  );
  return {
    name: 'saver-excalidraw-assets',
    configureServer(server) {
      server.middlewares.use('/excalidraw-assets/fonts', (req, res, next) => {
        const file = normalize(join(fonts, decodeURIComponent((req.url ?? '').split('?')[0])));
        if (!file.startsWith(fonts + sep) || !existsSync(file) || !statSync(file).isFile()) {
          return next();
        }
        res.setHeader('Content-Type', 'font/woff2');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      if (options.dir)
        cpSync(fonts, join(options.dir, 'excalidraw-assets/fonts'), { recursive: true });
    },
  };
}

/**
 * dist/sw.js from src/sw/sw.ts (and the push module it imports) after the app's bundle: a nested
 * library build to one IIFE, so the worker is a classic script with no chunks to import and its
 * URL never changes between deploys.
 */
function serviceWorker(define: Record<string, string>): Plugin {
  let outDir = '';
  let mode = 'production';
  return {
    name: 'saver-service-worker',
    apply: 'build',
    configResolved(config) {
      // An absolute --outDir (a scratch build) stays where it points.
      outDir = resolve(config.root, config.build.outDir);
      mode = config.mode;
    },
    async closeBundle() {
      await build({
        configFile: false,
        mode,
        logLevel: 'warn',
        publicDir: false,
        resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
        define,
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          target: 'es2023',
          lib: {
            entry: fileURLToPath(new URL('./src/sw/sw.ts', import.meta.url)),
            formats: ['iife'],
            name: 'saverServiceWorker',
            fileName: () => 'sw.js',
          },
        },
      });
    },
  };
}

/** The headers the build wrote, so `vite preview` serves exactly what the host will. */
function builtHeaders(): Record<string, string> | null {
  const file = fileURLToPath(new URL('./dist/_headers', import.meta.url));
  if (!existsSync(file)) return null;
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export default defineConfig(({ mode, isPreview }) => {
  const s = settings(mode === 'production' ? 'release' : mode);
  const functionsUrl = process.env.SAVER_FUNCTIONS_URL ?? '';
  const benchUrl = process.env.VITE_BENCH_URL || DEFAULT_BENCH_URL;
  const headers = securityHeaders(s.supabaseUrl, functionsUrl || undefined, benchUrl);
  const define = {
    __SUPABASE_URL__: JSON.stringify(s.supabaseUrl),
    __SUPABASE_ANON_KEY__: JSON.stringify(s.anonKey),
    __APP_VERSION__: JSON.stringify(process.env.SAVER_VERSION ?? '0.1.0'),
    __CUTOUTS_DEFAULT__: JSON.stringify(mode === 'e2e' ? 'off' : 'on'),
    __FUNCTIONS_URL__: JSON.stringify(functionsUrl),
    __BENCH_URL__: JSON.stringify(benchUrl),
  };
  return {
    plugins: [
      react(),
      tailwindcss(),
      headersFile(headers),
      excalidrawAssets(),
      serviceWorker(define),
    ],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    define,
    // The cut-out worker is an ES module worker built from this origin (worker-src 'self').
    worker: { format: 'es' },
    server: { port: PORT, strictPort: true, host: 'localhost' },
    preview: {
      port: PORT,
      strictPort: true,
      host: 'localhost',
      headers: (isPreview && builtHeaders()) || headers,
    },
    // No inlined assets: a data: font would need `font-src data:` in the CSP.
    build: {
      target: 'es2023',
      sourcemap: false,
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 1500,
    },
  };
});

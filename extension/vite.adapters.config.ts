// Builds adapters.bundle.js: one classic script (IIFE) that sets the global `SaverAdapters`
// (src/adapters/index.ts). `vite build -c vite.adapters.config.ts` writes dist-adapters/, which the
// Xcode build phase copies into the Mac and iPhone apps and SaverCore tests read. The extension
// build (vite.config.ts) writes the same file into dist/ for content scripts. One artifact serves
// debug and release hosts: fixture-host aliases come from the host, not from a build flag.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type UserConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
export const ADAPTERS_FILE = 'adapters.bundle.js';
/** WKWebView injects the whole script into every page; keep it small (WP-3.1). */
export const ADAPTERS_MAX_BYTES = 200 * 1024;

function sizeLimit(): Plugin {
  return {
    name: 'saver-adapters-size',
    generateBundle(_, bundle) {
      for (const out of Object.values(bundle)) {
        const bytes = Buffer.byteLength(out.type === 'chunk' ? out.code : out.source);
        if (bytes > ADAPTERS_MAX_BYTES)
          this.error(`${out.fileName} is ${bytes} bytes; the limit is ${ADAPTERS_MAX_BYTES}`);
      }
    },
  };
}

export function adaptersConfig(outDir: string): UserConfig {
  return {
    logLevel: 'warn',
    plugins: [sizeLimit()],
    build: {
      outDir,
      emptyOutDir: false,
      // Firefox for the extension; Safari 17 is the WebKit of macOS 14 and iOS 17.
      target: ['firefox140', 'safari17'],
      minify: true,
      sourcemap: false,
      lib: {
        entry: join(here, 'src/adapters/index.ts'),
        formats: ['iife'],
        name: 'SaverAdapters',
        fileName: () => ADAPTERS_FILE,
      },
    },
  };
}

export default defineConfig(adaptersConfig(join(here, 'dist-adapters')));

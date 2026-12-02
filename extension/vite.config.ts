// Builds the extension into dist/: the options page and popup (ES modules), the event page and
// injected content scripts (classic scripts, CLASSIC_SCRIPTS), adapters.bundle.js
// (vite.adapters.config.ts), manifest.json and _locales.
//
// `vite build` makes a dev build (gecko.id DEV_GECKO_ID, source maps, no minify). `vite build
// --mode release` makes the build to sign (the gecko.id in manifest.json, minified). Both
// compile in the default server: SAVER_SUPABASE_URL and SAVER_SUPABASE_ANON_KEY from the
// environment, then from .env.local in the repository root, else the local stack
// (`supabase status -o env`). The options page can point a build at another server.
// SAVER_VERSION sets the version. The manifest has no update_url: the XPI is installed by file.
// SAVER_LIBRARY_URL is the web library the sidebar links saved items to; a build for a hosted
// project (*.supabase.co) defaults to the deployed library, any other build has no links.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, defineConfig, type Plugin } from 'vite';
import { adaptersConfig } from './vite.adapters.config';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
// Dev builds have their own id, so a dev build and the signed XPI can both be installed.
const DEV_GECKO_ID = 'saver-dev@saver.invalid';

function envFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function localStack(): Record<string, string> {
  const dirs = [...(process.env.PATH ?? '').split(':'), join(homedir(), '.local/bin')];
  const binary = dirs.map((d) => join(d, 'supabase')).find((p) => existsSync(p));
  if (!binary) return {};
  try {
    const out = execFileSync(binary, ['status', '-o', 'env'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const values: Record<string, string> = {};
    for (const line of out.split('\n')) {
      const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
      if (m) values[m[1]] = m[2];
    }
    return { SAVER_SUPABASE_URL: values.API_URL, SAVER_SUPABASE_ANON_KEY: values.ANON_KEY };
  } catch {
    return {};
  }
}

export interface BuildSettings {
  release: boolean;
  supabaseUrl: string;
  anonKey: string;
  geckoId: string;
  version: string;
  /** The web library's address, '' when the build has none. */
  libraryUrl: string;
}

/** The deployed web library (docs/dev-plan/progress.md WP-10.8). */
const HOSTED_LIBRARY_URL = 'https://saver-library.pages.dev';

export function settings(mode: string): BuildSettings {
  const release = mode === 'release';
  const env: Record<string, string | undefined> = {
    ...envFile(join(repo, '.env.local')),
    ...process.env,
  };
  if (!env.SAVER_SUPABASE_URL || !env.SAVER_SUPABASE_ANON_KEY) {
    Object.assign(env, { ...localStack(), ...process.env });
  }
  const missing = ['SAVER_SUPABASE_URL', 'SAVER_SUPABASE_ANON_KEY'].filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(
      `Missing ${missing.join(', ')} (environment or .env.local), ` +
        'and the local stack is not running (supabase start).',
    );
  }
  const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8')) as {
    version: string;
    browser_specific_settings: { gecko: { id: string } };
  };
  return {
    release,
    supabaseUrl: env.SAVER_SUPABASE_URL!.replace(/\/+$/, ''),
    anonKey: env.SAVER_SUPABASE_ANON_KEY!,
    geckoId: release ? manifest.browser_specific_settings.gecko.id : DEV_GECKO_ID,
    version: env.SAVER_VERSION || manifest.version,
    libraryUrl: (
      env.SAVER_LIBRARY_URL ??
      (/\.supabase\.co$/i.test(new URL(env.SAVER_SUPABASE_URL!).hostname) ? HOSTED_LIBRARY_URL : '')
    ).replace(/\/+$/, ''),
  };
}

function defines(s: BuildSettings): Record<string, string> {
  return {
    __SUPABASE_URL__: JSON.stringify(s.supabaseUrl),
    __SUPABASE_ANON_KEY__: JSON.stringify(s.anonKey),
    __APP_VERSION__: JSON.stringify(s.version),
    __LIBRARY_URL__: JSON.stringify(s.libraryUrl),
  };
}

/** Scripts that are not modules: the event page, and content scripts that are injected. */
const CLASSIC_SCRIPTS: [entry: string, fileName: string][] = [
  ['src/background/main.ts', 'background.js'],
  ['src/content/reading/main.ts', 'content/reading.js'],
  ['src/content/hud/main.ts', 'content/hud.js'],
  ['src/content/hover/main.ts', 'content/hover.js'],
  ['src/content/snip/main.ts', 'content/snip.js'],
  ['src/content/amazon_visit/main.ts', 'content/amazon-visit.js'],
  ['src/content/drop/main.ts', 'content/drop.js'],
];

/** manifest.json and _locales into dist; then each classic script as one file. */
function extension(s: BuildSettings, outDir: string): Plugin {
  return {
    name: 'saver-extension',
    generateBundle() {
      const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
      manifest.version = s.version;
      manifest.host_permissions = [`${new URL(s.supabaseUrl).origin}/*`];
      manifest.browser_specific_settings.gecko.id = s.geckoId;
      delete manifest.browser_specific_settings.gecko.update_url;
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
      const locales = join(here, 'src/_locales');
      for (const locale of readdirSync(locales)) {
        const file = join(locales, locale, 'messages.json');
        if (existsSync(file)) {
          this.emitFile({
            type: 'asset',
            fileName: relative(join(here, 'src'), file),
            source: readFileSync(file, 'utf8'),
          });
        }
      }
    },
    async closeBundle() {
      for (const [entry, fileName] of CLASSIC_SCRIPTS) {
        await build({
          configFile: false,
          logLevel: 'warn',
          define: defines(s),
          build: {
            outDir,
            emptyOutDir: false,
            target: 'firefox140',
            minify: s.release,
            sourcemap: !s.release,
            lib: {
              entry: join(here, entry),
              formats: ['iife'],
              name: 'saver',
              fileName: () => fileName,
            },
          },
        });
      }
      // WP-3.1: adapters.bundle.js, for content scripts (scripting.executeScript files).
      await build({ configFile: false, ...adaptersConfig(outDir) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const s = settings(mode);
  const outDir = join(here, 'dist');
  return {
    root: join(here, 'src'),
    base: './',
    define: defines(s),
    plugins: [extension(s, outDir)],
    build: {
      outDir,
      emptyOutDir: true,
      target: 'firefox140',
      minify: s.release,
      sourcemap: !s.release,
      modulePreload: false,
      rollupOptions: {
        input: {
          options: join(here, 'src/options/options.html'),
          popup: join(here, 'src/popup/popup.html'),
          panel: join(here, 'src/panel/panel.html'),
          picker: join(here, 'src/picker/picker.html'),
          shelf: join(here, 'src/shelf/shelf.html'),
        },
      },
    },
  };
});

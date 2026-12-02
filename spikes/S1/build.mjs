// Builds dist/ for Spike S1. Reads ../../.env.local, then ./.env.local.
// Needs GECKO_ID, S1_SUPABASE_URL and S1_SUPABASE_ANON_KEY. S1_VERSION defaults to 0.0.1.
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function loadEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

const env = {
  ...loadEnv(join(here, '../../.env.local')),
  ...loadEnv(join(here, '.env.local')),
  ...process.env,
};
const missing = ['GECKO_ID', 'S1_SUPABASE_URL', 'S1_SUPABASE_ANON_KEY'].filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing in .env.local or the environment: ${missing.join(', ')}`);
  process.exit(1);
}
const supabaseUrl = env.S1_SUPABASE_URL.replace(/\/+$/, '');
const version = env.S1_VERSION || '0.0.1';

const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: { background: join(here, 'src/background.js'), s1: join(here, 'src/s1.js') },
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: 'firefox140',
  define: {
    __S1_URL__: JSON.stringify(supabaseUrl),
    __S1_ANON_KEY__: JSON.stringify(env.S1_SUPABASE_ANON_KEY),
  },
  logLevel: 'info',
});

copyFileSync(join(here, 'src/s1.html'), join(dist, 's1.html'));
const manifest = JSON.parse(readFileSync(join(here, 'src/manifest.template.json'), 'utf8'));
manifest.version = version;
manifest.browser_specific_settings.gecko.id = env.GECKO_ID;
manifest.host_permissions = [`${supabaseUrl}/*`];
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`dist/ ready: id=${env.GECKO_ID} version=${version} supabase=${supabaseUrl}`);

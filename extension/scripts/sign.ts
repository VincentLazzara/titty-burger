// Builds a release and signs it on AMO with the unlisted channel (docs/ops/signing-and-distribution.md).
//
//   node scripts/sign.ts [--dry-run]       (pnpm --filter @saver/extension run sign)
//
// Reads the environment, then .env.local in the repository root. Needs WEB_EXT_API_KEY and
// WEB_EXT_API_SECRET. The server comes from SAVER_SUPABASE_URL and SAVER_SUPABASE_ANON_KEY, else
// the local stack (vite.config.ts); SAVER_VERSION sets the version (else manifest.json). The
// gecko.id is the one in manifest.json. AMO signs each version once; the first signing claims
// the id. --dry-run builds and lints the release without the AMO step and without credentials.
// The signed XPI lands in web-ext-artifacts/.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const extension = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(extension, '..');
const dryRun = process.argv.includes('--dry-run');

function envFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

const env: Record<string, string | undefined> = {
  ...envFile(join(repo, '.env.local')),
  ...process.env,
};
const required = dryRun ? [] : ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'];
const missing = required.filter((key) => !env[key]);
if (missing.length) {
  console.error(`Missing in the environment or .env.local: ${missing.join(', ')}`);
  process.exit(1);
}

const bin = (name: string) => join(extension, 'node_modules', '.bin', name);
const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, { cwd: extension, stdio: 'inherit', env: env as NodeJS.ProcessEnv });

run(bin('vite'), ['build', '--mode', 'release']);
run(bin('web-ext'), ['lint', '--self-hosted', '--source-dir', 'dist']);
const manifest = JSON.parse(readFileSync(join(extension, 'dist/manifest.json'), 'utf8'));
console.log(`release ${manifest.version} for ${manifest.browser_specific_settings.gecko.id}`);
if (dryRun) {
  console.log('dry run: not signed');
  process.exit(0);
}
run(bin('web-ext'), [
  'sign',
  '--source-dir',
  'dist',
  '--artifacts-dir',
  'web-ext-artifacts',
  '--channel',
  'unlisted',
]);
const artifacts = join(extension, 'web-ext-artifacts');
const newest = readdirSync(artifacts)
  .filter((f) => f.endsWith('.xpi'))
  .map((f) => join(artifacts, f))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
console.log(`signed: ${newest}\ninstall it in Firefox: about:addons > Install Add-on From File`);

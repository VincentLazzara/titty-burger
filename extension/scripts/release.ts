// Extension release: build, sign on AMO (unlisted), publish the XPI and updates.json to Cloudflare Pages.
//
//   node scripts/release.ts [--dry-run] [--version X.Y.Z]     (pnpm --filter @saver/extension run release)
//
// Runs scripts/sign.ts, then scripts/publish-updates.ts. AMO signs each version once, so a new
// release needs a new version (--version sets SAVER_VERSION). Credentials come from the environment,
// then .env.local (docs/ops/release-runbook.md).
// --dry-run needs no credentials and sends nothing: it builds and lints the release bundle, packs it
// as an unsigned zip, and writes web-ext-artifacts/site/ (updates.json plus the XPI) without deploying.
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const extension = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const vi = args.indexOf('--version');
const version = vi >= 0 ? args[vi + 1] : undefined;
if (vi >= 0 && !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('--version needs X.Y.Z');
  process.exit(1);
}

const env: NodeJS.ProcessEnv = { ...process.env };
if (version) env.SAVER_VERSION = version;
if (dryRun) {
  env.PAGES_URL ||= 'https://dry-run.invalid';
  env.SAVER_SUPABASE_URL ||= 'https://dry-run.invalid';
  env.SAVER_SUPABASE_ANON_KEY ||= 'dry-run';
}

const script = (name: string, ...rest: string[]) =>
  execFileSync(process.execPath, [join(extension, 'scripts', name), ...rest], {
    cwd: extension,
    stdio: 'inherit',
    env,
  });

if (!dryRun) {
  script('sign.ts');
  script('publish-updates.ts');
  process.exit(0);
}

script('sign.ts', '--dry-run');
execFileSync(
  join(extension, 'node_modules/.bin/web-ext'),
  ['build', '--source-dir', 'dist', '--artifacts-dir', 'web-ext-artifacts', '--overwrite-dest'],
  { cwd: extension, stdio: 'inherit', env },
);
const artifacts = join(extension, 'web-ext-artifacts');
const zip = readdirSync(artifacts)
  .filter((f) => f.endsWith('.zip'))
  .map((f) => join(artifacts, f))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
script('publish-updates.ts', zip, '--dry-run');
console.log('dry run: stopped before AMO signing and the Pages deploy');

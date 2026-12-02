// Writes updates.json for a signed XPI and publishes both to the Cloudflare Pages project that
// serves the extension's update_url (docs/ops/signing-and-distribution.md, step 27).
//
//   node scripts/publish-updates.ts [path/to/signed.xpi] [--dry-run]
//
// Without a path it takes the newest .xpi in web-ext-artifacts/. Reads the environment, then
// .env.local. Needs PAGES_URL; publishing also needs CLOUDFLARE_API_TOKEN,
// CLOUDFLARE_ACCOUNT_ID and PAGES_PROJECT (scripts/pages-deploy.sh deploys the site directory).
// --dry-run writes web-ext-artifacts/site/ and does not deploy.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const extension = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(extension, '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const MIN_FIREFOX = '140.0';

function envFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const env: Record<string, string | undefined> = {
  ...envFile(join(repo, '.env.local')),
  ...process.env,
};
const missing = ['PAGES_URL'].filter((key) => !env[key]);
if (missing.length) fail(`Missing in the environment or .env.local: ${missing.join(', ')}`);

const artifacts = join(extension, 'web-ext-artifacts');
const given = args.find((a) => !a.startsWith('--'));
const xpi = given
  ? resolve(given)
  : existsSync(artifacts)
    ? readdirSync(artifacts)
        .filter((f) => f.endsWith('.xpi'))
        .map((f) => join(artifacts, f))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
    : undefined;
if (!xpi || !existsSync(xpi)) fail('No signed .xpi found. Run node scripts/sign.ts first.');

const manifest = JSON.parse(
  execFileSync('unzip', ['-p', xpi, 'manifest.json'], { encoding: 'utf8' }),
);
const id: string = manifest.browser_specific_settings?.gecko?.id;
const version: string = manifest.version;
const expected = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'))
  .browser_specific_settings.gecko.id as string;
if (id !== expected) fail(`The XPI is for ${id}, not the manifest.json id ${expected}.`);
if (!execFileSync('unzip', ['-l', xpi], { encoding: 'utf8' }).includes('META-INF/mozilla.rsa')) {
  console.warn('warning: the XPI has no Mozilla signature (META-INF/mozilla.rsa).');
}

const pagesUrl = env.PAGES_URL!.replace(/\/+$/, '');
const file = `saver-${version}.xpi`;
const hash = createHash('sha256').update(readFileSync(xpi)).digest('hex');
const site = join(artifacts, 'site');
rmSync(site, { recursive: true, force: true });
mkdirSync(join(site, 'xpi'), { recursive: true });
cpSync(join(repo, 'scripts/pages-site'), site, { recursive: true });
copyFileSync(xpi, join(site, 'xpi', file));
// Firefox needs only the newest version; older XPIs are not deployed again.
const updates = {
  addons: {
    [id]: {
      updates: [
        {
          version,
          update_link: `${pagesUrl}/xpi/${file}`,
          update_hash: `sha256:${hash}`,
          applications: { gecko: { strict_min_version: MIN_FIREFOX } },
        },
      ],
    },
  },
};
writeFileSync(join(site, 'updates.json'), `${JSON.stringify(updates, null, 2)}\n`);
console.log(`site: ${site}\n  updates.json -> ${version} (${pagesUrl}/xpi/${file})`);
if (dryRun) {
  console.log('dry run: not deployed');
  process.exit(0);
}
execFileSync('bash', [join(repo, 'scripts/pages-deploy.sh'), site], {
  stdio: 'inherit',
  env: env as NodeJS.ProcessEnv,
});
console.log(`check: curl -s ${pagesUrl}/updates.json`);

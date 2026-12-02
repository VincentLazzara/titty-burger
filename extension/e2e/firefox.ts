import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Browser as BrowserKind, createProfile } from '@puppeteer/browsers';
import puppeteer, { type Browser } from 'puppeteer-core';

const MACOS_FIREFOX = '/Applications/Firefox.app/Contents/MacOS/firefox';
const PROFILE_PREFIX = 'saver-firefox-';
const START_TIMEOUT_MS = 30_000;

/** Firefox binary: $FIREFOX_BIN, then the macOS default location, then `firefox` on PATH. */
export function firefoxPath(): string {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  if (process.platform === 'darwin' && existsSync(MACOS_FIREFOX)) return MACOS_FIREFOX;
  try {
    return execFileSync('which', ['firefox'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('Firefox not found. Install Firefox 140 or later, or set FIREFOX_BIN.');
  }
}

export interface LaunchOptions {
  extraPrefsFirefox?: Record<string, unknown>;
  /** Allow BiDi to open and script extension pages (moz-extension://). */
  systemAccess?: boolean;
  /**
   * A profile directory to use and keep (a restart test starts Firefox on it again). It gets the
   * prefs on first use. Without it, the profile is temporary.
   */
  profile?: string;
}

export interface Firefox {
  browser: Browser;
  /**
   * Closes the browser and ends every process of this Firefox. It removes the profile unless the
   * caller gave it.
   */
  close(): Promise<void>;
  /** Ends every process of this Firefox with SIGKILL (a crash); the profile stays. */
  kill(): Promise<void>;
}

const headless = () => process.env.HEADFUL !== '1';

// The prefs Puppeteer adds on top of the @puppeteer/browsers profile defaults.
const prefs = (options: LaunchOptions) => ({
  ...options.extraPrefsFirefox,
  'fission.webContentIsolationStrategy': 0,
});

/**
 * Launches Firefox over WebDriver BiDi. Set HEADFUL=1 to show the window.
 *
 * macOS: a Firefox that is a child process of the shell cannot read
 * ~/Library/Application Support/Firefox (privacy protection) and exits with "Could not find
 * profile folder". Started through LaunchServices (`open`) it can, so on macOS the harness starts
 * it with `open -n` and connects to it. Other platforms use `puppeteer.launch`.
 */
export function launchFirefox(options: LaunchOptions = {}): Promise<Firefox> {
  return process.platform === 'darwin' ? launchWithOpen(options) : launchChild(options);
}

async function launchChild(options: LaunchOptions): Promise<Firefox> {
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: firefoxPath(),
    headless: headless(),
    ...(options.profile ? { userDataDir: options.profile } : {}),
    // BiDi refuses moz-extension:// pages unless the remote agent may access privileged contexts.
    env: {
      ...process.env,
      ...(options.systemAccess ? { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } : {}),
    },
    extraPrefsFirefox: prefs(options),
  });
  return {
    browser,
    close: () => browser.close(),
    async kill() {
      browser.process()?.kill('SIGKILL');
      await sleep(500);
    },
  };
}

/** `/Applications/Firefox.app/Contents/MacOS/firefox` -> `/Applications/Firefox.app`. */
function appBundle(binary: string): string {
  const match = /^(.*?\.app)(\/|$)/.exec(binary);
  if (!match) throw new Error(`FIREFOX_BIN must be inside a .app bundle on macOS: ${binary}`);
  return match[1];
}

/** PIDs whose command line contains `tag` (the profile directory name). */
function pids(tag: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', '--', tag], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map(Number);
  } catch {
    return [];
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function signal(tag: string, name: 'TERM' | 'KILL'): void {
  try {
    execFileSync('pkill', [`-${name}`, '-f', '--', tag], { stdio: 'ignore' });
  } catch {
    // No process left.
  }
}

/** Waits for every process of this Firefox to exit, then sends SIGTERM and then SIGKILL. */
async function endProcesses(tag: string): Promise<void> {
  for (const name of [null, 'TERM', 'KILL'] as const) {
    if (name) signal(tag, name);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (pids(tag).length === 0) return;
      await sleep(100);
    }
  }
  throw new Error(`Firefox processes with ${tag} did not exit`);
}

/** The port that Firefox writes to WebDriverBiDiServer.json in the profile when BiDi listens. */
async function bidiPort(profile: string, tag: string, log: string): Promise<number> {
  const started = Date.now();
  const file = join(profile, 'WebDriverBiDiServer.json');
  while (Date.now() - started < START_TIMEOUT_MS) {
    try {
      return (JSON.parse(readFileSync(file, 'utf8')) as { ws_port: number }).ws_port;
    } catch {
      // Not written yet, or written in part.
    }
    if (Date.now() - started > 2_000 && pids(tag).length === 0) break;
    await sleep(100);
  }
  const output = existsSync(log) ? readFileSync(log, 'utf8') : '';
  throw new Error(`Firefox did not start WebDriver BiDi. Firefox output:\n${output}`);
}

async function launchWithOpen(options: LaunchOptions): Promise<Firefox> {
  const app = appBundle(firefoxPath());
  const owned = !options.profile;
  const profile = options.profile ?? (await mkdtemp(join(tmpdir(), PROFILE_PREFIX)));
  // Firefox and its child processes have the profile path in their command line (the children
  // with /private/ in front), so the directory name finds all of them and no other Firefox.
  const tag = basename(profile);
  const log = join(profile, 'firefox.log');
  const cleanUp = () => {
    signal(tag, 'KILL');
    if (owned) rmSync(profile, { recursive: true, force: true });
  };
  process.once('exit', cleanUp);

  try {
    if (!existsSync(join(profile, 'user.js'))) {
      await createProfile(BrowserKind.FIREFOX, { path: profile, preferences: prefs(options) });
    }
    // A profile used before still holds the last run's port.
    rmSync(join(profile, 'WebDriverBiDiServer.json'), { force: true });
    const env = options.systemAccess ? ['--env', 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1'] : [];
    execFileSync('open', [
      '-n',
      '-a',
      app,
      '--stderr',
      log,
      ...env,
      '--args',
      ...(headless() ? ['--headless'] : []),
      '--no-remote',
      '--profile',
      profile,
      '--remote-debugging-port',
      '0',
      'about:blank',
    ]);
    const port = await bidiPort(profile, tag, log);
    const browser = await puppeteer.connect({
      browserWSEndpoint: `ws://127.0.0.1:${port}/session`,
      protocol: 'webDriverBiDi',
    });
    return {
      browser,
      async close() {
        await Promise.race([browser.close(), sleep(10_000)]);
        await endProcesses(tag);
        process.off('exit', cleanUp);
        if (owned) rmSync(profile, { recursive: true, force: true });
      },
      async kill() {
        signal(tag, 'KILL');
        await endProcesses(tag);
        process.off('exit', cleanUp);
      },
    };
  } catch (error) {
    await endProcesses(tag).catch(() => undefined);
    process.off('exit', cleanUp);
    cleanUp();
    throw error;
  }
}

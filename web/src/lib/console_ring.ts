// The last console errors and warnings, for "Report a problem" (user, 2026-11-29: "Add quick bug
// note from saver, makes it easier than typing and pasting to claude"). main.tsx installs it at
// startup: console.error and console.warn are wrapped (they still print), and the window's
// uncaught errors and unhandled rejections are heard. Only the newest 20 stay, in memory; nothing
// is sent anywhere. Secrets (tokens, keys, emails) are replaced before anything is cut or kept.

export type ConsoleLevel = 'error' | 'warn' | 'uncaught' | 'rejection';

export interface ConsoleEntry {
  /** ISO time. */
  at: string;
  level: ConsoleLevel;
  text: string;
}

/** How long one value, and one entry, may be. */
const VALUE_MAX = 1000;
const ENTRY_MAX = 2000;
/** Lines of a stack kept after its message. */
const STACK_LINES = 6;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;
const SECRET =
  /\b(access_token|refresh_token|provider_token|provider_refresh_token|token_hash|api_?key|apikey|secret|password)(["']?\s*[:=]\s*["']?)[^\s"'&,}#]+/gi;
const BEARER = /\b(Bearer)\s+[^\s"',}]+/gi;
const SUPABASE_KEY = /\bsb_(secret|publishable)_[\w-]+/g;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * `text` without secrets: JWTs, `access_token=` and the like, Bearer tokens, Supabase keys and
 * (unless `emails` is false, for the user's own words) email addresses.
 */
export function redact(text: string, { emails = true }: { emails?: boolean } = {}): string {
  const out = text
    .replace(JWT, '[token]')
    .replace(SUPABASE_KEY, '[token]')
    .replace(BEARER, (_, word: string) => `${word} [token]`)
    .replace(SECRET, (_, key: string, sep: string) => `${key}${sep}[token]`);
  return emails ? out.replace(EMAIL, '[email]') : out;
}

/** A console argument as short text, its secrets replaced before it is cut. */
export function formatValue(value: unknown): string {
  if (value instanceof Error) {
    const head = `${value.name}: ${value.message}`;
    const stack = (value.stack ?? '')
      .split('\n')
      .filter((l) => l.trim() && !l.includes(value.message))
      .slice(0, STACK_LINES)
      .map((l) => `  ${l.trim()}`);
    return clip(redact([head, ...stack].join('\n')), VALUE_MAX);
  }
  if (typeof value === 'string') return clip(redact(value), VALUE_MAX);
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol')
    return String(value);
  try {
    return clip(redact(JSON.stringify(value) ?? String(value)), VALUE_MAX);
  } catch {
    return '[object]';
  }
}

export class ConsoleRing {
  private readonly list: ConsoleEntry[] = [];

  constructor(
    readonly size = 20,
    private readonly now: () => number = Date.now,
  ) {}

  push(level: ConsoleLevel, args: readonly unknown[]): void {
    try {
      const text = clip(redact(args.map(formatValue).join(' ')), ENTRY_MAX);
      this.list.push({ at: new Date(this.now()).toISOString(), level, text });
      if (this.list.length > this.size) this.list.splice(0, this.list.length - this.size);
    } catch {
      // A report's context is a convenience: a value that cannot be read is not kept.
    }
  }

  /** Oldest first. */
  entries(): ConsoleEntry[] {
    return [...this.list];
  }
}

const installed = new WeakMap<object, ConsoleRing>();
let current: ConsoleRing | null = null;

/** Wraps the window's console and hears its errors; once per window. */
export function installConsoleRing(
  win: Window = window,
  options: { size?: number; now?: () => number } = {},
): ConsoleRing {
  const had = installed.get(win);
  if (had) return had;
  const ring = new ConsoleRing(options.size, options.now);
  installed.set(win, ring);
  current = ring;
  const console = (win as Window & { console: Console }).console;
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      ring.push(level, args);
    };
  }
  win.addEventListener('error', (e) => {
    const event = e as ErrorEvent;
    const where = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
    ring.push('uncaught', [
      event.error instanceof Error ? event.error : `${event.message}${where}`,
    ]);
  });
  win.addEventListener('unhandledrejection', (e) => {
    ring.push('rejection', [(e as PromiseRejectionEvent).reason]);
  });
  return ring;
}

/** What the installed ring holds now (none before main.tsx installs it, as in unit tests). */
export function recentConsole(): ConsoleEntry[] {
  return current?.entries() ?? [];
}

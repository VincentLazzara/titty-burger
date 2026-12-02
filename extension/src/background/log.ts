// The diagnostic log (docs/dev-plan/10 WP-0.12): the last 1000 entries in storage.local, so they
// survive an event-page restart. An entry has ids, states, counts and error codes. Titles, notes,
// URLs and tokens never go in: field values pass `redactField` before they are stored, and the
// rules are the ones in tools/fixtures/log-redaction-cases.json (every layer reads that file).
import type { KeyValueStore } from '../sync/auth';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogValue = string | number | boolean | null;
export type LogFields = Record<string, LogValue | undefined>;

export interface LogEntry {
  /** Counts up for the life of the install, so a gap shows where entries were dropped. */
  n: number;
  t: string;
  level: LogLevel;
  area: string;
  event: string;
  fields: Record<string, LogValue>;
}

export interface Logger {
  log(level: LogLevel, area: string, event: string, fields?: LogFields): void;
}

export const LOG_KEY = 'saver.log';
export const LOG_CAPACITY = 1000;
export const MAX_FIELDS = 12;
export const REDACTED = '[redacted]';

export const REDACTION = {
  keyWords: [
    'authorization',
    'cookie',
    'token',
    'secret',
    'password',
    'apikey',
    'key',
    'url',
    'uri',
    'href',
    'title',
    'note',
    'body',
    'text',
    'html',
    'email',
    'name',
  ],
  maxChars: 120,
  rules: [
    {
      name: 'authorization',
      pattern: '\\bauthorization\\s*[:=]\\s*(?:bearer\\s+|basic\\s+)?\\S+',
      flags: 'i',
      replace: 'Authorization: [redacted]',
    },
    {
      name: 'bearer',
      pattern: '\\bbearer\\s+[A-Za-z0-9._~+/=-]+',
      flags: 'i',
      replace: 'Bearer [redacted]',
    },
    {
      name: 'jwt',
      pattern: '\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*',
      flags: '',
      replace: '[jwt]',
    },
    {
      name: 'url',
      pattern: '[A-Za-z][A-Za-z0-9+.-]*://\\S+',
      flags: '',
      replace: '[url]',
    },
    {
      name: 'email',
      pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}',
      flags: '',
      replace: '[email]',
    },
  ],
} as const;

const COMPILED = REDACTION.rules.map((r) => ({ re: new RegExp(r.pattern, `${r.flags}g`), r }));

/** One field as it is stored: sensitive keys and values removed, strings cut, objects dropped. */
export function redactField(key: string, value: unknown): LogValue {
  if (value === null || value === undefined) return null;
  const plain = key.toLowerCase().replace(/[_-]/g, '');
  if (REDACTION.keyWords.some((word) => plain.includes(word))) return REDACTED;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return '[omitted]';
  return cut(redactText(value));
}

/** The value rules only: for event and area names, and for text that has no key. */
export function redactText(text: string): string {
  return COMPILED.reduce((out, { re, r }) => out.replace(re, r.replace), text);
}

function cut(text: string): string {
  const chars = Array.from(text);
  return chars.length > REDACTION.maxChars
    ? `${chars.slice(0, REDACTION.maxChars).join('')}…`
    : text;
}

export function redactFields(fields: LogFields): Record<string, LogValue> {
  const out: Record<string, LogValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (Object.keys(out).length >= MAX_FIELDS) break;
    out[key.slice(0, 40)] = redactField(key, value);
  }
  return out;
}

/** The class and the code of an error, never its message: messages carry URLs. */
export function errorFields(error: unknown): LogFields {
  if (!(error instanceof Error)) return { error: typeof error };
  const { code, status } = error as { code?: unknown; status?: unknown };
  return {
    error: error.name,
    code: typeof code === 'string' || typeof code === 'number' ? code : undefined,
    status: typeof status === 'number' ? status : undefined,
  };
}

interface Options {
  key?: string;
  capacity?: number;
  now?: () => number;
}

/**
 * A ring of the last `capacity` entries under one storage key. Callers do not wait: entries
 * queue in memory and one write at a time folds them in, so concurrent calls never lose or
 * duplicate an entry. A new instance over the same store continues the same ring (an event-page
 * restart). A storage failure drops the entries and never reaches the caller.
 */
export class RingLog implements Logger {
  private readonly key: string;
  private readonly capacity: number;
  private readonly now: () => number;
  private pending: Omit<LogEntry, 'n'>[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: KeyValueStore,
    options: Options = {},
  ) {
    this.key = options.key ?? LOG_KEY;
    this.capacity = options.capacity ?? LOG_CAPACITY;
    this.now = options.now ?? Date.now;
  }

  log(level: LogLevel, area: string, event: string, fields: LogFields = {}): void {
    this.pending.push({
      t: new Date(this.now()).toISOString(),
      level,
      area: redactText(area).slice(0, 40),
      event: redactText(event).slice(0, 60),
      fields: redactFields(fields),
    });
    this.chain = this.chain.then(() => this.write());
  }

  debug = (area: string, event: string, fields?: LogFields) =>
    this.log('debug', area, event, fields);
  info = (area: string, event: string, fields?: LogFields) => this.log('info', area, event, fields);
  warn = (area: string, event: string, fields?: LogFields) => this.log('warn', area, event, fields);
  error = (area: string, event: string, fields?: LogFields) =>
    this.log('error', area, event, fields);

  /** Resolves when every entry logged so far is stored. */
  flush(): Promise<void> {
    return this.chain;
  }

  /** The stored entries, oldest first. */
  async entries(): Promise<LogEntry[]> {
    await this.chain;
    return this.read();
  }

  async clear(): Promise<void> {
    await this.chain;
    this.pending = [];
    await this.store.remove(this.key);
  }

  private async write(): Promise<void> {
    const batch = this.pending.splice(0);
    if (!batch.length) return;
    try {
      const stored = await this.read();
      let n = (stored.at(-1)?.n ?? 0) + 1;
      for (const entry of batch) stored.push({ n: n++, ...entry });
      await this.store.set(this.key, JSON.stringify(stored.slice(-this.capacity)));
    } catch {
      // Logging must not fail the work it describes.
    }
  }

  private async read(): Promise<LogEntry[]> {
    try {
      const parsed: unknown = JSON.parse((await this.store.get(this.key)) ?? '[]');
      return Array.isArray(parsed) ? (parsed as LogEntry[]) : [];
    } catch {
      return [];
    }
  }
}

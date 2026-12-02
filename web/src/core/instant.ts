// Synced timestamps compared as instants, never as text (WP-10.74 round 2). This browser writes
// toISOString's "2026-11-29T06:23:27.697Z"; the server's echo of the same instant is
// "2026-11-29T06:23:27.697+00:00", a time the server stamps itself (created_at) carries
// microseconds ("…27.697738+00:00"), and a whole second has no fraction ("…27+00:00"). So the same
// instant can be two strings, and the string order inverts within a second ("…27Z" sorts after
// "…27.1+00:00"). Round 1 found "Mark as read" Undo comparing read_at as text after a sync.

// The library index sorts the same rows again on every change: each spelling is parsed once.
const parsed = new Map<string, number | null>();

/** Epoch microseconds of a timestamp; null when it is unset or not a time. */
function micros(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const known = parsed.get(value);
  if (known !== undefined) return known;
  if (parsed.size > 50_000) parsed.clear();
  const us = parse(value);
  parsed.set(value, us);
  return us;
}

function parse(value: string): number | null {
  // Date.parse keeps milliseconds: the digits past them are added as microseconds.
  const m = /(\d{2}:\d{2}:\d{2})\.(\d+)/.exec(value);
  const ms = Date.parse(m ? value.replace(m[0], `${m[1]}.${m[2].slice(0, 3)}`) : value);
  if (Number.isNaN(ms)) return null;
  const sub = m ? Number((m[2].slice(3) + '000').slice(0, 3)) : 0;
  return ms * 1000 + sub;
}

/** Whether two timestamps are the same instant (both unset counts as the same). */
export function sameInstant(a: unknown, b: unknown): boolean {
  return micros(a) === micros(b);
}

/** Orders timestamps by time, unset (or not a time) first; 0 for the same instant. */
export function compareInstants(a: unknown, b: unknown): number {
  const x = micros(a);
  const y = micros(b);
  if (x === y) return 0;
  if (x === null) return -1;
  if (y === null) return 1;
  return x < y ? -1 : 1;
}

/**
 * When a row was made: its created_at, or, while the server has not answered for a row this
 * browser just made, its UUIDv7 id's time (as core/scope.ts createdMs does for items). Before,
 * such a row compared as '' and counted as the oldest of all.
 */
function createdMicros(row: { id?: unknown; created_at?: unknown }): number | null {
  const us = micros(row.created_at);
  if (us !== null) return us;
  const hex = String(row.id ?? '')
    .replaceAll('-', '')
    .slice(0, 12);
  return /^[0-9a-f]{12}$/i.test(hex) ? parseInt(hex, 16) * 1000 : null;
}

/** Orders rows by when they were made, oldest first; 0 for the same instant (see createdMicros). */
export function compareCreated(
  a: { id?: unknown; created_at?: unknown },
  b: { id?: unknown; created_at?: unknown },
): number {
  const x = createdMicros(a);
  const y = createdMicros(b);
  if (x === y) return 0;
  if (x === null) return -1;
  if (y === null) return 1;
  return x < y ? -1 : 1;
}

/** A key that is the same for the same instant, for maps and signatures ('' when unset). */
export function instantKey(value: unknown): string {
  const us = micros(value);
  return us === null ? '' : String(us);
}

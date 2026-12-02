// Page times to UTC. Abbreviations map to their region zone, not a fixed offset: pages often keep
// "EST" during daylight time (S5 saw this on HiBid), and the region zone gives the wall time they mean.

export type Instant = { iso: string; tzAssumed: boolean };

const ZONES: Record<string, string> = {
  ET: 'America/New_York',
  EST: 'America/New_York',
  EDT: 'America/New_York',
  CT: 'America/Chicago',
  CST: 'America/Chicago',
  CDT: 'America/Chicago',
  MT: 'America/Denver',
  MST: 'America/Denver',
  MDT: 'America/Denver',
  PT: 'America/Los_Angeles',
  PST: 'America/Los_Angeles',
  PDT: 'America/Los_Angeles',
  AKST: 'America/Anchorage',
  AKDT: 'America/Anchorage',
  HST: 'Pacific/Honolulu',
  BST: 'Europe/London',
  CET: 'Europe/Paris',
  CEST: 'Europe/Paris',
  AEST: 'Australia/Sydney',
  AEDT: 'Australia/Sydney',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const ZONE = String.raw`(Z|[+-]\d{2}:?\d{2}|(?:UTC|GMT)(?:\s?[+-]\d{1,2}(?::?\d{2})?)?|${Object.keys(ZONES).join('|')})`;
const TIME = String.raw`(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?(?:\.\d+)?\s*([ap]\.?m\.?)?`;
const MONTH = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const WEEKDAY = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+)?`;
const SEP = String.raw`,?\s*(?:at|@|-|–|,)?\s*`;
const END = String.raw`(?:\s*\(?${ZONE}\)?)?(?![\w:])`;

const ISO_RE = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})[T ]${TIME}${END}`, 'i');
const MDY_RE = new RegExp(
  String.raw`^${WEEKDAY}${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})${SEP}${TIME}${END}`,
  'i',
);
const DMY_RE = new RegExp(
  String.raw`^${WEEKDAY}(\d{1,2})(?:st|nd|rd|th)?\s+${MONTH},?\s+(\d{4})${SEP}${TIME}${END}`,
  'i',
);

function zoneOffsetMinutes(utcMs: number, zone: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(utcMs))) p[part.type] = Number(part.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** UTC milliseconds for a wall time in an IANA zone. */
export function zonedToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  zone: string,
): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = wall - zoneOffsetMinutes(wall, zone) * 60000;
  const second = zoneOffsetMinutes(first, zone);
  return wall - second * 60000;
}

function fixedOffsetMinutes(token: string): number | null {
  const t = token.toUpperCase().replace(/\s/g, '');
  if (t === 'Z' || t === 'UTC' || t === 'GMT') return 0;
  const m = /^(?:UTC|GMT)?([+-])(\d{1,2}):?(\d{2})?$/.exec(t);
  if (!m) return null;
  const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return minutes > 14 * 60 ? null : (m[1] === '-' ? -1 : 1) * minutes;
}

function build(
  y: number,
  mo: number,
  d: number,
  hRaw: string,
  miRaw: string | undefined,
  sRaw: string | undefined,
  ampm: string | undefined,
  zoneToken: string | undefined,
  hostZone: string,
): Instant | null {
  let h = Number(hRaw);
  const mi = Number(miRaw ?? 0);
  const s = Number(sRaw ?? 0);
  if (ampm) {
    if (h < 1 || h > 12) return null;
    const pm = ampm.toLowerCase().startsWith('p');
    h = (h % 12) + (pm ? 12 : 0);
  } else if (miRaw === undefined) return null; // "at 7" with no minutes or am/pm is not a time
  if (h > 23 || mi > 59 || s > 59 || mo < 1 || mo > 12 || d < 1) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || y < 2000 || y > 2100) return null;
  let ms: number;
  let tzAssumed = false;
  // Zone words must be upper case: "7 pm Mt. Vernon" is not Mountain Time.
  if (zoneToken && /^[a-z]+$/i.test(zoneToken) && zoneToken !== zoneToken.toUpperCase())
    zoneToken = undefined;
  if (zoneToken) {
    const fixed = fixedOffsetMinutes(zoneToken);
    if (fixed !== null) ms = Date.UTC(y, mo - 1, d, h, mi, s) - fixed * 60000;
    else ms = zonedToUtc(y, mo, d, h, mi, s, ZONES[zoneToken.toUpperCase()]);
  } else {
    ms = zonedToUtc(y, mo, d, h, mi, s, hostZone);
    tzAssumed = true;
  }
  return { iso: new Date(ms).toISOString().replace('.000Z', 'Z'), tzAssumed };
}

/** Reads a date with a time at the start of `text`. A date without a time is not an instant. */
export function instantAt(text: string, hostZone: string): Instant | null {
  const t = text.trim();
  let m = ISO_RE.exec(t);
  if (m) return build(+m[1], +m[2], +m[3], m[4], m[5], m[6], m[7], m[8], hostZone);
  m = MDY_RE.exec(t);
  if (m)
    return build(
      +m[3],
      MONTHS.indexOf(m[1].toLowerCase()) + 1,
      +m[2],
      m[4],
      m[5],
      m[6],
      m[7],
      m[8],
      hostZone,
    );
  m = DMY_RE.exec(t);
  if (m)
    return build(
      +m[3],
      MONTHS.indexOf(m[2].toLowerCase()) + 1,
      +m[1],
      m[4],
      m[5],
      m[6],
      m[7],
      m[8],
      hostZone,
    );
  return null;
}

/** Epoch seconds or milliseconds from a machine-readable attribute, or an ISO string. */
export function instantFromMachine(raw: string, hostZone: string): Instant | null {
  const t = raw.trim();
  if (/^\d{10}$/.test(t) || /^\d{13}$/.test(t)) {
    const ms = t.length === 10 ? Number(t) * 1000 : Number(t);
    const year = new Date(ms).getUTCFullYear();
    if (year < 2000 || year > 2100) return null;
    return { iso: new Date(ms).toISOString().replace('.000Z', 'Z'), tzAssumed: false };
  }
  return instantAt(t, hostZone);
}

export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

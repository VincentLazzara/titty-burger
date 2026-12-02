// The parts of Foundation's Calendar that the library rules use (SaverCore `SearchChipParser`,
// `DatePreset`, `SearchDates`), for one time zone and first weekday. Instants are epoch ms.
// Arithmetic is on local wall-clock fields, as Calendar does: adding a day keeps the time of day
// across a DST change, and adding a month clamps the day to the month's length.

export interface Calendar {
  timeZone: string;
  /** 1 = Sunday … 7 = Saturday, as Foundation counts. */
  firstWeekday: number;
}

export type Unit = 'day' | 'week' | 'month' | 'year';

export interface Interval {
  start: number;
  end: number;
}

interface Fields {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  ms: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function fields(ms: number, timeZone: string): Fields {
  const out: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    y: out.year,
    m: out.month,
    d: out.day,
    h: out.hour === 24 ? 0 : out.hour,
    mi: out.minute,
    s: out.second,
    ms: ((ms % 1000) + 1000) % 1000,
  };
}

/** Local time minus UTC at `ms`, in ms. */
function offset(ms: number, timeZone: string): number {
  const f = fields(ms, timeZone);
  return Date.UTC(f.y, f.m - 1, f.d, f.h, f.mi, f.s, f.ms) - ms;
}

/** The instant of a local wall-clock time. Fields may overflow (month 13, day 0). */
export function fromLocal(
  cal: Calendar,
  y: number,
  m: number,
  d = 1,
  h = 0,
  mi = 0,
  s = 0,
  ms = 0,
) {
  const wall = Date.UTC(y, m - 1, d, h, mi, s, ms);
  const first = wall - offset(wall, cal.timeZone);
  const second = wall - offset(first, cal.timeZone);
  if (second === first) return first;
  // A wall time in a DST gap: the later guess, as Calendar moves forward over the gap.
  return Math.max(first, second);
}

export function local(cal: Calendar, ms: number): Fields {
  return fields(ms, cal.timeZone);
}

export function startOfDay(cal: Calendar, ms: number): number {
  const f = local(cal, ms);
  return fromLocal(cal, f.y, f.m, f.d);
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Calendar.date(byAdding:value:to:). */
export function add(cal: Calendar, unit: Unit, value: number, ms: number): number {
  const f = local(cal, ms);
  if (unit === 'day' || unit === 'week') {
    const days = unit === 'week' ? value * 7 : value;
    return fromLocal(cal, f.y, f.m, f.d + days, f.h, f.mi, f.s, f.ms);
  }
  const months = unit === 'year' ? value * 12 : value;
  const index = f.y * 12 + (f.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return fromLocal(cal, y, m, Math.min(f.d, daysInMonth(y, m)), f.h, f.mi, f.s, f.ms);
}

/** Calendar.dateInterval(of:for:): the day, week, month or year that contains `ms`. */
export function interval(cal: Calendar, unit: Unit, ms: number): Interval {
  const f = local(cal, ms);
  switch (unit) {
    case 'day':
      return { start: fromLocal(cal, f.y, f.m, f.d), end: fromLocal(cal, f.y, f.m, f.d + 1) };
    case 'week': {
      const weekday = new Date(Date.UTC(f.y, f.m - 1, f.d)).getUTCDay() + 1;
      const back = (weekday - cal.firstWeekday + 7) % 7;
      return {
        start: fromLocal(cal, f.y, f.m, f.d - back),
        end: fromLocal(cal, f.y, f.m, f.d - back + 7),
      };
    }
    case 'month':
      return { start: fromLocal(cal, f.y, f.m, 1), end: fromLocal(cal, f.y, f.m + 1, 1) };
    case 'year':
      return { start: fromLocal(cal, f.y, 1, 1), end: fromLocal(cal, f.y + 1, 1, 1) };
  }
}

/** The browser's calendar: its time zone and the locale's first weekday. */
export function browserCalendar(): Calendar {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let firstWeekday = 1;
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    // Intl counts 1 = Monday … 7 = Sunday.
    if (info) firstWeekday = (info.firstDay % 7) + 1;
  } catch {
    // An unknown locale keeps Sunday.
  }
  return { timeZone, firstWeekday };
}

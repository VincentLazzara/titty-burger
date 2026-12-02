// Light date grouping on every layout (F5, R-14): Today, Yesterday, Earlier this week, Last week,
// then the month ("October"), with the year for earlier years ("October 2025"). The groups follow
// the user's calendar (time zone and first weekday) and the sort: the saved date for Newest, the
// updated date for Recently updated, none for Random. Stamps are not items: a layout places them
// (layout.ts), and selection, the overlay and the arrow keys pass over them.
import type { Row } from '@saver/extension/sync/merge';
import { add, interval, local, type Calendar } from '@/core/calendar';
import { createdMs } from '@/core/scope';
import { t } from '@/messages/t';
import type { DisplaySettings } from '@/ui/display/settings';

export interface DateGroup {
  key: string;
  label: string;
}

const monthFormats = new Map<string, Intl.DateTimeFormat>();
function monthName(ms: number, cal: Calendar, withYear: boolean): string {
  const id = `${cal.timeZone}|${withYear}`;
  let f = monthFormats.get(id);
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, {
      month: 'long',
      year: withYear ? 'numeric' : undefined,
      timeZone: cal.timeZone,
    });
    monthFormats.set(id, f);
  }
  return f.format(ms);
}

/** The group a date falls in, seen at `now`. */
export function dateGroup(ms: number, now: number, cal: Calendar): DateGroup {
  const today = interval(cal, 'day', now).start;
  if (ms >= today) return { key: 'today', label: t('dateGroup.today') };
  if (ms >= add(cal, 'day', -1, today))
    return { key: 'yesterday', label: t('dateGroup.yesterday') };
  const week = interval(cal, 'week', now).start;
  if (ms >= week) return { key: 'week', label: t('dateGroup.earlierThisWeek') };
  if (ms >= add(cal, 'week', -1, week)) return { key: 'lastWeek', label: t('dateGroup.lastWeek') };
  const f = local(cal, ms);
  const thisYear = local(cal, now).y === f.y;
  return { key: `${f.y}-${f.m}`, label: monthName(ms, cal, !thisYear) };
}

const timeOf = (v: unknown): number | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const ms = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

/** The date an item is grouped by under a sort: saved, updated, or none (Random). */
export function stampDate(item: Row, sort: DisplaySettings['sort']): number | null {
  if (sort === 'random') return null;
  if (sort === 'updated') return timeOf(item.updated_at) ?? createdMs(item);
  return createdMs(item);
}

export interface Stamp extends DateGroup {
  /** The entry the group starts at. */
  before: number;
}

/** The stamps of a list in the order shown: one where each group starts. */
export function stampsFor(
  items: readonly Row[],
  display: Pick<DisplaySettings, 'sort' | 'dates' | 'layout'>,
  now: number,
  cal: Calendar,
): Stamp[] {
  if (!display.dates || display.sort === 'random' || display.layout === 'film') return [];
  const out: Stamp[] = [];
  let last: string | null = null;
  items.forEach((item, before) => {
    const ms = stampDate(item, display.sort);
    if (ms == null) return;
    const group = dateGroup(ms, now, cal);
    if (group.key !== last) out.push({ ...group, before });
    last = group.key;
  });
  return out;
}

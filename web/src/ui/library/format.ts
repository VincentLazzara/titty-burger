// Dates, sizes and hosts as the library shows them, in the browser's locale.
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "3 minutes ago", "yesterday", "in 2 hours". */
export function relative(ms: number, now = Date.now()): string {
  const s = Math.round((ms - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day');
  if (abs < 365 * 86_400) return rtf.format(Math.round(s / (30 * 86_400)), 'month');
  return rtf.format(Math.round(s / (365 * 86_400)), 'year');
}

export const formatDate = (ms: number) => dateFmt.format(ms);
export const formatDateTime = (ms: number) => dateTimeFmt.format(ms);

const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayYearFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** "Nov 3": a day this year, short. */
export const shortDay = (ms: number) => dayFmt.format(ms);

/** Whole calendar days from `ms` to `now`, in the browser's time zone (0 today, 1 yesterday). */
export function daysAgo(ms: number, now = Date.now()): number {
  const day = (x: number) => {
    const d = new Date(x);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.round((day(now) - day(ms)) / 86_400_000);
}

/**
 * When a card was saved, as its long-hover caption says it (R-21): "Saved today", "Saved
 * yesterday", "Saved 3 days ago" up to six days, then "Saved Nov 3", with the year when it is not
 * this one ("Saved Nov 3, 2025"). A time ahead of the clock reads as today.
 */
export function savedLabel(ms: number, now = Date.now()): string {
  const days = daysAgo(ms, now);
  if (days <= 0) return t('card.saved.today');
  if (days === 1) return t('card.saved.yesterday');
  if (days <= 6) return t('card.saved.daysAgo', { n: days });
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return t('card.saved.on', { date: sameYear ? dayFmt.format(ms) : dayYearFmt.format(ms) });
}

/** A placard's inventory date: "2026.11.03". */
export function inventoryDate(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())}`;
}

export function formatBytes(n: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: units[i],
    unitDisplay: 'short',
    maximumFractionDigits: v < 10 && i ? 1 : 0,
  }).format(v);
}

/** A price in its currency; `whole` drops the cents of a whole price ("$299", catalog captions). */
export function formatPrice(
  amount: unknown,
  currency: unknown,
  { whole = false }: { whole?: boolean } = {},
): string | null {
  const n = typeof amount === 'number' ? amount : typeof amount === 'string' ? Number(amount) : NaN;
  if (!Number.isFinite(n)) return null;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: typeof currency === 'string' && currency ? currency : 'USD',
      ...(whole && Number.isInteger(n)
        ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
        : {}),
    }).format(n);
  } catch {
    return String(n);
  }
}

export function host(item: Row): string | null {
  if (typeof item.source_domain === 'string' && item.source_domain) return item.source_domain;
  try {
    return item.source_url ? new URL(String(item.source_url)).hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/** A site's name as the card shows it: what the page says it is, else its host. */
export function siteName(item: Row): string | null {
  const name = typeof item.source_site_name === 'string' ? item.source_site_name.trim() : '';
  return name || host(item);
}

const SUBTYPES: Record<string, string> = {
  plain: 'txt',
  jpeg: 'jpg',
  markdown: 'md',
  quicktime: 'mov',
};
/** Office types whose subtype names no extension. */
const OFFICE: Record<string, string> = {
  'application/msword': 'doc',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
/** Types that say nothing of what the file is. */
const VAGUE = new Set(['application/octet-stream', 'binary/octet-stream', 'application/unknown']);
const EXTENSION = /^(?=.*[a-z])[a-z0-9]{1,5}$/i;

/** The extension a type names ("application/pdf" is PDF), or null. */
function typeExtension(mime: unknown): string | null {
  if (typeof mime !== 'string' || !mime.includes('/')) return null;
  const type = mime.split(';')[0].trim().toLowerCase();
  if (VAGUE.has(type)) return null;
  if (OFFICE[type]) return OFFICE[type];
  // A structured suffix names the syntax, not the file ("image/svg+xml" is SVG).
  const subtype = type.split('/')[1].split('+')[0];
  const sub = SUBTYPES[subtype] ?? subtype.split(/[.-]/).pop() ?? '';
  return EXTENSION.test(sub) ? sub : null;
}

/**
 * A file's extension for its card ("PDF"): from its type, else from its name. The title is
 * whatever the user calls it, so a dot in it ("Budget v1.2") is not a type: the name's extension
 * counts only when it has a letter, and only when the type says nothing or is plain text (a
 * Markdown or CSV file is often sent as text/plain) (review 2026-11-08).
 */
export function fileExtension(name: unknown, mime: unknown): string | null {
  const fromType = typeExtension(mime);
  const tail = typeof name === 'string' ? /\.([a-z0-9]{1,5})$/i.exec(name.trim())?.[1] : null;
  const fromName = tail && EXTENSION.test(tail) ? tail : null;
  const out = fromType && !(fromType === 'txt' && fromName) ? fromType : (fromName ?? fromType);
  return out ? out.toUpperCase() : null;
}

/** Where an idea came from: the page's title, else its site. */
export function sourceLine(item: Row): string | null {
  return (item.source_title as string) || host(item);
}

/** A short plain-text excerpt of Markdown for cards. */
export function excerpt(md: unknown, max = 280): string {
  if (typeof md !== 'string') return '';
  const text = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

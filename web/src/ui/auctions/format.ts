// Times as Auctions and the alerts say them.
const timeFmt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const dayTimeFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate()
  );
}

/** "4:05 PM" today, else "Nov 7, 4:05 PM": when an end time was read. */
export function clockTime(ms: number, now: number): string {
  return sameDay(ms, now) ? timeFmt.format(ms) : dayTimeFmt.format(ms);
}

/** The end of the local day of `now`. */
export function endOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

// vitest:date_stamps (WP-10.23, R-14): the light date groups every layout shows. Groups follow a
// fixed clock and the user's calendar (time zone and week start): Today, Yesterday, Earlier this
// week, Last week, then the month, with the year for earlier years. They follow the sort (saved
// date for Newest, updated date for Recently updated, none for Random) and the Date stamps switch.
// Masonry places a stamp cell in the column where its group starts; Grid and Justified give the
// row holding a group's first item a top margin; the arrow keys never land on a stamp.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import type { Calendar } from '@/core/calendar';
import { gridLayout, justifiedLayout, masonry, STAMP } from '@/ui/library/layout';
import { dateGroup, stampsFor } from './stamps';
import { moveIn } from './nav';

// Wednesday 2026-11-11, 15:00 in New York.
const NOW = Date.parse('2026-11-11T20:00:00Z');
const MONDAY: Calendar = { timeZone: 'America/New_York', firstWeekday: 2 };
const SUNDAY: Calendar = { timeZone: 'America/New_York', firstWeekday: 1 };
const at = (iso: string) => Date.parse(iso);

describe('date groups', () => {
  it('names today, yesterday, this week, last week, then months', () => {
    const g = (iso: string, cal = MONDAY) => dateGroup(at(iso), NOW, cal).label;
    expect(g('2026-11-11T14:00:00Z')).toBe('Today');
    // 23:30 on the 10th in New York is still yesterday there, though the 11th in UTC.
    expect(g('2026-11-11T04:30:00Z')).toBe('Yesterday');
    expect(g('2026-11-09T15:00:00Z')).toBe('Earlier this week');
    expect(g('2026-11-03T15:00:00Z')).toBe('Last week');
    expect(g('2026-11-01T15:00:00Z')).toBe('November');
    expect(g('2026-10-20T15:00:00Z')).toBe('October');
    expect(g('2025-10-20T15:00:00Z')).toBe('October 2025');
    // A clock that runs ahead on another device is today, not the future.
    expect(g('2026-11-12T20:00:00Z')).toBe('Today');
  });

  it('follows the week start', () => {
    // Sunday the 8th: last week for a Monday start, this week for a Sunday start.
    expect(dateGroup(at('2026-11-08T15:00:00Z'), NOW, MONDAY).label).toBe('Last week');
    expect(dateGroup(at('2026-11-08T15:00:00Z'), NOW, SUNDAY).label).toBe('Earlier this week');
  });
});

const item = (id: string, created: string, updated = created) =>
  ({ id, created_at: created, updated_at: updated }) as unknown as Row;

describe('stamps for a list', () => {
  const list = [
    item('a', '2026-11-11T14:00:00Z', '2026-10-01T10:00:00Z'),
    item('b', '2026-11-11T13:00:00Z', '2026-10-01T09:00:00Z'),
    item('c', '2026-11-10T15:00:00Z', '2026-11-11T15:00:00Z'),
    item('d', '2026-10-02T15:00:00Z'),
  ];

  it('stamps the first item of each group by the saved date', () => {
    const s = stampsFor(list, { sort: 'newest', dates: true, layout: 'masonry' }, NOW, MONDAY);
    expect(s.map((x) => [x.before, x.label])).toEqual([
      [0, 'Today'],
      [2, 'Yesterday'],
      [3, 'October'],
    ]);
  });

  it('uses the updated date for Recently updated', () => {
    const s = stampsFor(list, { sort: 'updated', dates: true, layout: 'grid' }, NOW, MONDAY);
    expect(s.map((x) => [x.before, x.label])).toEqual([
      [0, 'October'],
      [2, 'Today'],
      [3, 'October'],
    ]);
  });

  it('has none for Random, with the switch off, or in Film', () => {
    expect(
      stampsFor(list, { sort: 'random', dates: true, layout: 'masonry' }, NOW, MONDAY),
    ).toEqual([]);
    expect(
      stampsFor(list, { sort: 'newest', dates: false, layout: 'masonry' }, NOW, MONDAY),
    ).toEqual([]);
    expect(stampsFor(list, { sort: 'newest', dates: true, layout: 'film' }, NOW, MONDAY)).toEqual(
      [],
    );
  });
});

describe('stamps in the layouts', () => {
  const h = () => 100;

  it('starts each masonry group on a line of its own, across the columns, with room above', () => {
    // Three columns of 100 px cards at 300 px each; groups start at items 0 and 4.
    const m = masonry(7, h, 940, 300, 20, [], { stamps: [0, 4] });
    expect(m.stamps).toHaveLength(2);
    const [first, second] = m.stamps;
    expect(first).toMatchObject({ x: 0, y: 0, w: 940, h: STAMP.cell });
    // The first group's cards sit under its stamp.
    for (const i of [0, 1, 2]) expect(m.placed[i].y).toBe(STAMP.cell);
    // The second stamp comes below every card of the first group, with the group's room.
    const lowest = Math.max(...m.placed.slice(0, 4).map((p) => p.y + p.h));
    expect(second.y).toBe(lowest + STAMP.group);
    expect(second.w).toBe(940);
    for (const i of [4, 5, 6]) expect(m.placed[i].y).toBe(second.y + STAMP.cell);
    // Stamps are not items: the placed items are exactly the 7 cards.
    expect(m.placed.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('gives Grid and Justified rows a margin only where a group starts', () => {
    const g = gridLayout(8, { width: 940, size: 220, gap: 20, nameLine: 0, stamps: [0, 5] });
    // Four columns: rows [0-3], [4-7]; group starts at 0 (row 0) and 5 (row 1).
    expect(g.columns).toBe(4);
    expect(g.placed[0].y).toBe(STAMP.margin);
    expect(g.placed[4].y).toBe(g.placed[0].y + g.placed[0].h + 20 + STAMP.margin);
    expect(g.stamps.map((s) => s.before)).toEqual([0, 5]);
    // The label sits above the first item of its group, aligned to it, not across the row.
    expect(g.stamps[1].x).toBe(g.placed[5].x);
    expect(g.stamps[1].w).toBe(g.placed[5].w);
    expect(g.stamps[1].y + g.stamps[1].h).toBeLessThanOrEqual(g.placed[5].y);

    const none = gridLayout(8, { width: 940, size: 220, gap: 20, nameLine: 0, stamps: [] });
    expect(none.placed[4].y).toBe(none.placed[0].h + 20);

    const j = justifiedLayout(Array(6).fill(1.5), {
      width: 1000,
      size: 260,
      gap: 10,
      stamps: [3],
    });
    const rowOf = (i: number) => j.placed[i].y;
    const stampRow = rowOf(3);
    const plain = justifiedLayout(Array(6).fill(1.5), {
      width: 1000,
      size: 260,
      gap: 10,
      stamps: [],
    });
    expect(stampRow - plain.placed[3].y).toBe(STAMP.margin);
    expect(j.stamps[0].x).toBe(j.placed[3].x);
  });

  it('moves the arrow keys from card to card, never onto a stamp', () => {
    const m = masonry(6, h, 940, 300, 20, [], { stamps: [0, 3] });
    // Down from the first card of column 0 goes to the next card in that column.
    const below = moveIn(m, 0, 'down');
    expect(m.placed[below].column).toBe(m.placed[0].column);
    expect(below).not.toBe(0);
    for (let i = 0; i < 6; i++)
      for (const dir of ['up', 'down', 'left', 'right'] as const) {
        const to = moveIn(m, i, dir);
        expect(to).toBeGreaterThanOrEqual(0);
        expect(to).toBeLessThan(6);
      }
  });
});

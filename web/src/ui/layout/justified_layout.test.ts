// vitest:justified_layout (WP-10.23, 07 §4.4): Justified rows are one height, fill the width
// within 1 px, keep each picture's proportion, never grow an item past 1.25×, and the last row
// keeps the target height (size × 0.75) at the left. An unknown proportion counts as square.
import { describe, expect, it } from 'vitest';
import { justifiedAspect, justifiedLayout } from '@/ui/library/layout';

const rows = (l: ReturnType<typeof justifiedLayout>) => {
  const out = new Map<number, typeof l.placed>();
  for (const p of l.placed) out.set(p.row!, [...(out.get(p.row!) ?? []), p]);
  return [...out.values()];
};

// A mix of portrait, landscape, square and panorama pictures.
const ASPECTS = [1.5, 0.66, 1, 1.78, 0.75, 2.4, 1.33, 0.8, 1, 1.5, 0.56, 1.2, 1.9, 0.7, 1];

describe('justified rows', () => {
  for (const width of [390, 768, 1180, 1600])
    for (const size of [140, 260, 560])
      it(`fill ${width} px at size ${size}`, () => {
        const l = justifiedLayout(ASPECTS, { width, size, gap: 10 });
        const lines = rows(l);
        const target = Math.round(size * 0.75);
        lines.forEach((line, n) => {
          const last = n === lines.length - 1;
          // One height per row.
          expect(new Set(line.map((p) => p.h)).size).toBe(1);
          // Items in order, separated by the gap.
          for (let i = 1; i < line.length; i++)
            expect(line[i].x - (line[i - 1].x + line[i - 1].w)).toBeGreaterThanOrEqual(9);
          const right = line[line.length - 1].x + line[line.length - 1].w;
          if (!last) {
            expect(Math.abs(right - width)).toBeLessThanOrEqual(1);
            expect(line[0].x).toBe(0);
          } else {
            expect(right).toBeLessThanOrEqual(width);
            if (right < width - 1) expect(line[0].h).toBe(target);
          }
          // Never grown past 1.25× the target height.
          expect(line[0].h).toBeLessThanOrEqual(Math.ceil(target * 1.25));
          // Each item keeps its picture's proportion (within the rounding of a pixel or two).
          for (const p of line) {
            const a = justifiedAspect(ASPECTS[p.index]);
            expect(Math.abs(p.w - a * p.h)).toBeLessThanOrEqual(2.5);
          }
        });
        expect(l.placed.map((p) => p.index)).toEqual(ASPECTS.map((_, i) => i));
      });

  it('keeps the target height on a short last row, at the left', () => {
    const l = justifiedLayout([1, 1, 1, 1, 1.5], { width: 1000, size: 200, gap: 10 });
    const lines = rows(l);
    const last = lines[lines.length - 1];
    expect(last[0].h).toBe(150);
    expect(last[0].x).toBe(0);
  });

  it('never grows a row past 1.25× even when it cannot fill', () => {
    const l = justifiedLayout([0.5], { width: 1000, size: 200, gap: 10 });
    expect(l.placed[0].h).toBe(150);
    const tall = justifiedLayout([3, 3, 0.4, 0.4, 0.4, 3], { width: 500, size: 400, gap: 10 });
    for (const p of tall.placed) expect(p.h).toBeLessThanOrEqual(375);
  });

  it('counts an unknown proportion as square', () => {
    expect(justifiedAspect(null)).toBe(1);
    expect(justifiedAspect(Number.NaN)).toBe(1);
    expect(justifiedAspect(0)).toBe(1);
    expect(justifiedAspect(10)).toBe(3);
  });
});

// vitest:page_rail (phase-6 QA 9): the inspector (Insert, Format, Style, Info) makes room beside the
// page only on a window wide enough for both; on a narrower one (854 px with the sidebar) it lies
// over the page, so the page column keeps its width and its title and toolbars do not wrap. A
// polaroid page style frames pictures, not catalog tiles: they keep their plate's own inset.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../../../styles.css'), 'utf8');

/** The `@media (min-width: N)` blocks that hold `selector`, as their widths. */
function mediaWidthsOf(selector: string): number[] {
  const out: number[] = [];
  const re = /@media \(min-width: (\d+)px\) \{([\s\S]*?)\n\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) if (m[2].includes(selector)) out.push(+m[1]);
  return out;
}

describe('the inspector rail', () => {
  it('pushes the page aside only on a window at least 1200 px wide', () => {
    const widths = mediaWidthsOf('.page-root[data-inspector]');
    expect(widths.length).toBe(1);
    expect(widths[0]).toBeGreaterThanOrEqual(1200);
    // Never outside a wide-window query.
    const bare = css.replace(/@media[^{]*\{[\s\S]*?\n\}/g, '');
    expect(bare).not.toMatch(/\.page-root\[data-inspector\]\s*\{[^}]*padding-right/);
  });
});

describe('a polaroid page', () => {
  it('gives pictures their matte and leaves catalog tiles their plate', () => {
    expect(css).toMatch(
      /\.page-doc\[data-cards='polaroid'\] \.card-frame:not\(\.page-list-line, \.catalog-frame\) \{\s*padding: 6px 6px 16px;/,
    );
  });
});

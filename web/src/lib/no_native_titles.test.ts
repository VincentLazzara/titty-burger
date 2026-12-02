// vitest:no_native_titles (WP-10.29, R-57, audit #32): tooltips are `Tip` (400 ms, one style),
// never the browser's `title=` on something you can press. The files WP-10.29 owns have none;
// the rest of web/src/ui is listed by owning track for each track to sweep its own files.
import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles } from './audit_files';
import { ownerOf } from './owners';
import { nativeTitleFindings } from './source_audit';

describe('native titles', () => {
  it('finds title= on interactive elements only', () => {
    const src = [
      '<button title="Copy">x</button>',
      '<span title={name}>{name}</span>',
      '<div role="button" onClick={() => go()} title={t("open")} />',
      '<DialogContent title={t("settings")}>',
      '<Button variant="ghost" title="Undo" />',
      '<MenuItem onSelect={() => (a > b ? x() : y())} title="Pin">',
      '<a href={url} title={url}>',
      '<svg><title>Logo</title></svg>',
    ].join('\n');
    expect(nativeTitleFindings(src).map((f) => f.line)).toEqual([1, 3, 5, 6, 7]);
  });

  it('leaves none in the files WP-10.29 owns, and lists the rest by track', () => {
    const byTrack = new Map<string, string[]>();
    for (const path of sourceFiles(['.tsx'])) {
      if (!path.startsWith('ui/')) continue;
      for (const f of nativeTitleFindings(readSource(path))) {
        const track = ownerOf(path) ?? 'none';
        byTrack.set(track, [...(byTrack.get(track) ?? []), `${path}:${f.line} ${f.text}`]);
      }
    }
    const others = [...byTrack].filter(([track]) => track !== 'I');
    if (others.length)
      console.info(
        `title= left for other tracks:\n${others
          .map(([track, list]) => `  ${track}: ${list.length}\n    ${list.join('\n    ')}`)
          .join('\n')}`,
      );
    expect(byTrack.get('I') ?? []).toEqual([]);
    // WP-10.30 swept the other tracks' files: none is left anywhere in web/src.
    expect(Object.fromEntries(others)).toEqual({});
  });
});

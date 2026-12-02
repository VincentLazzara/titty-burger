// The ASCII effect's glyphs (WP-10.64, ADR-0021 §3): a built-in 8 × 8 bitmap for each character
// of the ramp, so the effect needs no canvas text and draws the same in Node, in every browser and
// with every installed font (the pinned output hashes depend on it). Each glyph is 8 rows, top to
// bottom; bit 7 is the left column. Coverage rises along the ramp (0, 4, 8, 12, 16, 20, 24, 28,
// 30, 41 of 64 cells), so a darker tone always reads as a denser character.

/** The ramp from the mockup (Main.dc.html, EffectImage.dc.html), lightest first. */
export const RAMP = ' .:-=+*#%@';

const rows = (...r: string[]): number[] =>
  r.map((s) => parseInt(s.replace(/\./g, '0').replace(/#/g, '1'), 2));

export const GLYPH_SIZE = 8;

/** One entry per RAMP character, in RAMP order. */
export const GLYPHS: readonly (readonly number[])[] = [
  // ' '
  rows(
    '........',
    '........',
    '........',
    '........',
    '........',
    '........',
    '........',
    '........',
  ),
  // '.'
  rows(
    '........',
    '........',
    '........',
    '........',
    '........',
    '...##...',
    '...##...',
    '........',
  ),
  // ':'
  rows(
    '........',
    '...##...',
    '...##...',
    '........',
    '........',
    '...##...',
    '...##...',
    '........',
  ),
  // '-'
  rows(
    '........',
    '........',
    '........',
    '.######.',
    '.######.',
    '........',
    '........',
    '........',
  ),
  // '='
  rows(
    '........',
    '........',
    '########',
    '........',
    '........',
    '########',
    '........',
    '........',
  ),
  // '+'
  rows(
    '........',
    '...##...',
    '...##...',
    '.######.',
    '.######.',
    '...##...',
    '...##...',
    '........',
  ),
  // '*'
  rows(
    '........',
    '...##...',
    '##.##.##',
    '..####..',
    '..####..',
    '##.##.##',
    '...##...',
    '........',
  ),
  // '#'
  rows(
    '..#..#..',
    '..#..#..',
    '########',
    '..#..#..',
    '..#..#..',
    '########',
    '..#..#..',
    '..#..#..',
  ),
  // '%'
  rows(
    '###...##',
    '#.#..##.',
    '###.##..',
    '...##...',
    '..##.###',
    '.##..#.#',
    '##...###',
    '........',
  ),
  // '@'
  rows(
    '.######.',
    '##....##',
    '##.#####',
    '##.##.##',
    '##.#####',
    '##......',
    '##....#.',
    '.######.',
  ),
];

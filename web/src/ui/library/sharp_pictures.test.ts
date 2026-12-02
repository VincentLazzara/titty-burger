// vitest:sharp_pictures (review 2026-11-29): a picture drawn in a big box (a short row's tile, a
// bento's cover) loads the picture itself, not its 512 px thumbnail, which looked soft there; a
// small box keeps the thumbnail, so a grid of cards never fetches originals. The box's width in
// device pixels decides, and the cover fit's crop: a tall box over a wide picture needs its height
// times the picture's proportion.
import { describe, expect, it } from 'vitest';
import { SHARP_ABOVE, wantsFull } from './media';

const thumb = { width: 512, height: 384 };
const picture = { width: 4032, height: 3024 };

describe('a picture in a box', () => {
  it('keeps the thumbnail in a box of 400 px or less, at any pixel ratio', () => {
    expect(SHARP_ABOVE).toBe(400);
    expect(wantsFull({ w: 260, h: 260 }, 2, picture, thumb)).toBe(false);
    expect(wantsFull({ w: 400, h: 300 }, 3, picture, thumb)).toBe(false);
    expect(wantsFull({ w: 188, h: 250 }, 2, picture, thumb)).toBe(false);
  });

  it('loads the picture itself in a big box whose device pixels pass the thumbnail', () => {
    // A short row's 930 px tile, a bento hero cover of 650 × 344.
    expect(wantsFull({ w: 930, h: 250 }, 1, picture, thumb)).toBe(true);
    expect(wantsFull({ w: 650, h: 344 }, 2, picture, thumb)).toBe(true);
  });

  it('counts the crop of a cover fit: a tall box over a wide picture', () => {
    // 420 × 500 over a 4:3 picture draws it 667 px wide.
    expect(wantsFull({ w: 420, h: 500 }, 1, picture, thumb)).toBe(true);
  });

  it('keeps the thumbnail when the box is big but the thumbnail covers it', () => {
    expect(wantsFull({ w: 450, h: 300 }, 1, picture, { width: 512, height: 384 })).toBe(false);
  });

  it('keeps the thumbnail when there is no picture size to go by', () => {
    expect(wantsFull({ w: 930, h: 250 }, 2, { width: null, height: null }, thumb)).toBe(false);
  });
});

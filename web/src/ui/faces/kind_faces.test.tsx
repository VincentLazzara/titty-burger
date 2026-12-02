// @vitest-environment jsdom
// vitest:kind_faces (WP-10.55; the user, 2026-11-13: "card saved things is good. make it able to
// adapt aspect ratios"). A page that says what it is wears its kind's face in place of the website
// card: an article a reading card at its picture's own shape within READING_RATIO (kicker
// "site · section", title, "By author · N min read", an arrow), a book its cover, a film or a video
// a poster or a still, a recipe an index card. Each face's parts add up to the height counted
// before anything loads, in a natural card and in a grid cell; a page style's own face and the
// `kind` switch off keep the website card, and nothing stored changes.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KIND_FACES_OFF, withoutKindFaces } from '@/core/ai_features';
import { AI_SWITCHES } from '@/ui/settings/AiSettings';
import { asset, draw, item, px, stacked, stubBrowser } from './card_test_kit';
import {
  BOOK,
  bylineOf,
  clampRatio,
  kindFaceOf,
  kindParts,
  kindPicture,
  MIN_PICTURE,
  POSTER,
  READING,
  READING_RATIO,
  readingRatio,
  readMinutes,
  RECIPE,
  recipeLine,
  recipeRest,
  yearOf,
} from './kind_layout';
import { slateType } from './Kind';
import { CARD_BAR, cardAspect, faceLayout } from './layout';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const article = (fields: Partial<Row> = {}) =>
  item({
    id: 'art',
    type: 'bookmark',
    title: 'The quiet return of the reading room | The Atlantic',
    source_url: 'https://www.theatlantic.com/culture/archive/2026/11/reading-rooms/1/',
    source_site_name: 'The Atlantic',
    source_kind: 'article',
    source_kind_by: 'page',
    source_author: 'Ada Lovelace',
    source_section: 'Culture',
    source_facts: { minutes: 9, word_count: 2070 },
    ...fields,
  });

const preview = (width: number, height: number) => asset('preview', { width, height });

describe('which face', () => {
  it('follows the kind the page says, else an article type', () => {
    const page = (fields: Partial<Row>) =>
      item({ type: 'bookmark', source_url: 'https://x.org/a', ...fields });
    expect(kindFaceOf(page({ source_kind: 'article' }))).toBe('reading');
    expect(kindFaceOf(page({ type: 'article' }))).toBe('reading');
    expect(kindFaceOf(page({ source_kind: 'book' }))).toBe('book');
    expect(kindFaceOf(page({ source_kind: 'movie' }))).toBe('poster');
    expect(kindFaceOf(page({ source_kind: 'video', type: 'video' }))).toBe('poster');
    expect(kindFaceOf(page({ source_kind: 'recipe' }))).toBe('recipe');
    // A product or an album keeps its website card, even saved as an article.
    expect(kindFaceOf(page({ source_kind: 'product', type: 'article' }))).toBeNull();
    expect(kindFaceOf(page({ source_kind: 'music' }))).toBeNull();
    expect(kindFaceOf(page({}))).toBeNull();
    // Not a page: never.
    expect(kindFaceOf(item({ type: 'note', source_kind: 'article' }))).toBeNull();
    expect(kindFaceOf(item({ type: 'product', source_kind: 'book' }))).toBeNull();
  });

  it('is the Home face for a page that knows its kind; a page style’s own face wins', () => {
    const assets = [preview(1200, 800)];
    expect(faceLayout(article(), assets, 260).face).toBe('reading');
    expect(faceLayout(article(), assets, 260, { face: 'site' }).face).toBe('reading');
    expect(faceLayout(article(), assets, 260, { face: 'placard' }).face).toBe('placard');
    expect(faceLayout(article(), assets, 260, { face: 'postcard' }).face).toBe('postcard');
  });

  it('turns back into the website card with the kind switch off, and keeps the stored kind', () => {
    expect(AI_SWITCHES).toContain('kind');
    const rows = [article(), item({ id: 'img', type: 'image' })];
    const off = withoutKindFaces(rows);
    expect(off[0][KIND_FACES_OFF]).toBe(true);
    expect(off[0].source_kind).toBe('article');
    expect(off[0].source_facts).toEqual({ minutes: 9, word_count: 2070 });
    // Rows that could not wear a kind face are the same objects.
    expect(off[1]).toBe(rows[1]);
    expect(withoutKindFaces([rows[1]])).toEqual([rows[1]]);
    const layout = faceLayout(off[0], [preview(1200, 800)], 260);
    expect(layout.face).toBe('site');
    // The website card no longer takes its look from the stored kind either.
    const video = withoutKindFaces([
      item({ type: 'bookmark', source_url: 'https://x.org/clip', source_kind: 'video' }),
    ])[0];
    expect(faceLayout(video, [preview(1280, 720)], 260).site?.kind).toBe('website');
    const { host } = draw(off[0], { assets: [preview(1200, 800)] });
    expect(host.dataset.face).toBe('site');
  });
});

describe('the reading card', () => {
  it('takes its picture’s own shape, held to READING_RATIO (one constant)', () => {
    expect(READING_RATIO).toEqual({ min: 4 / 5, max: 2 });
    expect(readingRatio(preview(1200, 800))).toBeCloseTo(1.5);
    expect(readingRatio(preview(600, 1200))).toBe(READING_RATIO.min);
    expect(readingRatio(preview(2400, 600))).toBe(READING_RATIO.max);
    expect(readingRatio(asset('preview', { width: null, height: null }))).toBe(1.6);
    expect(readingRatio(null)).toBe(READING.plainRatio);
    expect(clampRatio(5, 1, 2, 1.5)).toBe(2);
    expect(clampRatio(null, 1, 2, 1.5)).toBe(1.5);
    const w = 300;
    // A landscape picture: the card is that shape (its words fit over it).
    expect(faceLayout(article({ title: 'Reading rooms' }), [preview(1200, 800)], w).height).toBe(
      200,
    );
    // Words that need more than the picture gives: the card grows to hold them and the bar's room.
    const long = kindParts('reading', article(), [preview(1200, 800)], w);
    expect(long.height).toBe(Math.max(200, long.words + READING.above));
    // A tall picture is allowed, down to 4:5; a taller one is cropped to it.
    expect(faceLayout(article(), [preview(800, 1000)], w).height).toBe(375);
    expect(faceLayout(article(), [preview(600, 1400)], w).height).toBe(375);
    // A very wide picture grows to hold the words and the hover bar's room.
    const wide = kindParts('reading', article(), [preview(3000, 1000)], w);
    expect(wide.height).toBe(wide.words + READING.above);
    expect(wide.height).toBeGreaterThan(w / READING_RATIO.max);
    expect(cardAspect(article({ title: 'Reading rooms' }), [preview(1200, 800)])).toBeCloseTo(1.5);
  });

  it('says “site · section”, the title and “By author · N min read”; no decorative arrow', () => {
    const { host, frame } = draw(article(), { assets: [preview(1200, 800)], width: 300 });
    expect(host.dataset.face).toBe('reading');
    const body = frame.querySelector('[data-face-body="reading"]')!;
    expect(body.hasAttribute('data-pictured')).toBe(true);
    expect(body.textContent).toContain('The Atlantic · Culture');
    // The site's name repeated in the title is cleaned for display.
    expect(frame.querySelector('[data-reading-title]')!.textContent).toBe(
      'The quiet return of the reading room',
    );
    expect(frame.querySelector('[data-reading-byline]')!.textContent).toBe(
      'By Ada Lovelace · 9 min read',
    );
    // The hover bar opens the page: the ↗ that said so on every card went (H10, round 3).
    expect(frame.querySelector('[data-reading-arrow]')).toBeNull();
    expect(frame.querySelector('.face-reading-scrim')).not.toBeNull();
  });

  it('says each part only when it is known', () => {
    expect(bylineOf(article(), 'Ada Lovelace')).toBe('By Ada Lovelace · 9 min read');
    expect(bylineOf(article({ source_facts: null }), 'Ada Lovelace')).toBe('By Ada Lovelace');
    expect(bylineOf(article(), null)).toBe('9 min read');
    expect(bylineOf(article({ source_facts: { word_count: 2300 } }), null)).toBe('10 min read');
    expect(readMinutes(article({ source_facts: { word_count: 40 } }))).toBe(1);
    expect(bylineOf(article({ source_facts: {} }), null)).toBeNull();
    const bare = article({ source_section: null, source_author: null, source_facts: null });
    const { frame } = draw(bare, { assets: [preview(1200, 800)] });
    expect(frame.querySelector('[data-reading-byline]')).toBeNull();
    expect(frame.querySelector('.face-reading-kicker')!.textContent).toBe('The Atlantic');
  });

  it('never takes a page screenshot or the icon for its picture', () => {
    const shot = asset('screenshot', { width: 1280, height: 800 });
    const icon = asset('icon', { width: 180, height: 180, mime: 'image/png' });
    expect(kindPicture(article(), [shot, icon])).toBeNull();
    const og = preview(1200, 630);
    expect(kindPicture(article(), [shot, icon, og])).toBe(og);
    const big = asset('article_image', { id: 'big', width: 2000, height: 1000 });
    const small = asset('article_image', { id: 'small', width: 200, height: 100 });
    expect(kindPicture(article(), [small, big])).toBe(big);
  });

  it('without a picture: the site’s color and one of the page patterns behind the words', () => {
    const row = article({ source_theme_color: '#1f4e79' });
    const parts = kindParts('reading', row, [], 300);
    expect(parts.picture).toBeNull();
    expect(parts.titleLines).toBeLessThanOrEqual(READING.plainLines);
    expect(parts.height).toBe(
      Math.max(Math.round(300 / READING.plainRatio), parts.words + READING.above),
    );
    const { frame } = draw(row, { width: 300 });
    const ground = frame.querySelector<HTMLElement>('[data-ground]')!;
    expect(['dots', 'diagonal', 'graph', 'lines', 'reverse', 'grain']).toContain(
      ground.dataset.ground,
    );
    expect(ground.style.backgroundColor).not.toBe('');
    expect(ground.querySelector('span')!.style.backgroundImage).toMatch(/gradient/);
    expect(frame.querySelector('.face-reading-scrim')).toBeNull();
    // One site, one pattern.
    expect(kindParts('reading', article({ id: 'other' }), [], 300).pattern).toBe(parts.pattern);
  });

  it('its words add up to the height counted, over a picture and in a grid cell', () => {
    for (const assets of [[preview(1200, 800)], [preview(600, 1400)], []]) {
      for (const width of [180, 260, 340]) {
        const row = article({ body_md: 'Read on the train; the part about Carnegie libraries.' });
        const { frame, height } = draw(row, { assets, width });
        const parts = kindParts('reading', row, assets, width);
        expect(height).toBe(parts.height);
        const words = frame.querySelector<HTMLElement>('[data-reading-words]')!;
        expect(stacked(words)).toBe(parts.words);
        expect(parts.words + READING.above).toBeLessThanOrEqual(height);
        expect(frame.querySelector('[data-note-snippet]')).not.toBeNull();
      }
    }
    const cell = faceLayout(article({ title: 'A'.repeat(140) }), [preview(1200, 800)], 160, {
      fit: 'cell',
      box: 160,
    });
    expect(cell.height).toBe(160);
    expect(cell.kindFace!.words + READING.above).toBeLessThanOrEqual(160);
    // The hover bar rides above the words.
    expect(cell.bar).toBe(cell.kindFace!.words - READING.pad + READING.barGap);
  });

  it('keeps the hover bar at its foot above the words, clear of the corner row (R-21, R-23)', () => {
    // The corner row: 8 px in, the 24 px select circle; the bar is 34 px (CARD_BAR.height).
    const corner = 8 + 24;
    expect(READING.above).toBe(READING.barGap - READING.pad + CARD_BAR.height + 6 + corner);
    const rows = [
      article(),
      article({ title: 'A'.repeat(140), body_md: 'Two lines of a note about the reading room.' }),
      article({ source_section: null, source_author: null, source_facts: null }),
    ];
    for (const row of rows)
      for (const assets of [[preview(1200, 800)], [preview(3000, 1000)], []])
        for (const width of [180, 260, 340]) {
          const L = faceLayout(row, assets, width);
          // Just over the words' first line, and its top stays under the corner row with a gap.
          expect(L.bar).toBe(L.kindFace!.words - READING.pad + READING.barGap);
          expect(L.height - L.bar - CARD_BAR.height).toBeGreaterThanOrEqual(corner + 6);
        }
    // The read-later card of the review (260 px, 16:10): the bar sits in its lower half.
    const card = faceLayout(article(), [preview(1600, 1000)], 260);
    expect(card.height - card.bar - CARD_BAR.height).toBeGreaterThan(corner);
    // A cell too small for that room puts the bar at the foot, never up in the corner row.
    const tiny = faceLayout(article({ title: 'A'.repeat(140) }), [preview(1200, 800)], 120, {
      fit: 'cell',
      box: 120,
    });
    expect(tiny.kindFace!.words + READING.above).toBeGreaterThan(120);
    expect(tiny.bar).toBe(8);
  });
});

describe('the book', () => {
  const book = (fields: Partial<Row> = {}) =>
    item({
      id: 'bk',
      type: 'bookmark',
      title: 'Middlemarch',
      source_url: 'https://www.goodreads.com/book/show/19089.Middlemarch',
      source_kind: 'book',
      source_kind_by: 'page',
      source_author: 'George Eliot',
      source_facts: { isbn: '9780141439549', year: 1871 },
      ...fields,
    });

  it('stands its cover on a stage with a spine, then the title and author', () => {
    const assets = [asset('preview', { width: 400, height: 600 })];
    const { host, frame, height } = draw(book(), { assets, width: 240 });
    expect(host.dataset.face).toBe('book');
    expect(frame.querySelector('[data-cover="picture"]')).not.toBeNull();
    expect(frame.querySelector('.face-book-spine')).not.toBeNull();
    expect(frame.querySelector('[data-book-title]')!.textContent).toBe('Middlemarch');
    expect(frame.textContent).toContain('George Eliot');
    const body = frame.querySelector<HTMLElement>('[data-face-body="book"]')!;
    expect(stacked(body)).toBe(height);
    const parts = kindParts('book', book(), assets, 240);
    expect(parts.cover!.width / parts.cover!.height).toBeCloseTo(400 / 600, 1);
    expect(parts.pic).toBe(parts.cover!.height + 2 * BOOK.stagePad);
  });

  it('without a picture: a typeset cover with the title; the author once, below it', () => {
    const { frame, height } = draw(book(), { width: 240 });
    const cover = frame.querySelector<HTMLElement>('[data-cover="typeset"]')!;
    expect(cover.textContent).toContain('Middlemarch');
    // The words below name the author, so the cover does not repeat it (design review).
    expect(cover.textContent).not.toContain('George Eliot');
    expect(frame.textContent!.match(/George Eliot/g)).toHaveLength(1);
    expect(frame.querySelector('.face-typeset-author')).toBeNull();
    expect(stacked(frame.querySelector<HTMLElement>('[data-face-body="book"]')!)).toBe(height);
    expect(yearOf(book())).toBe(1871);
  });

  it('fits a grid cell', () => {
    const L = faceLayout(book(), [asset('preview', { width: 400, height: 600 })], 180, {
      fit: 'cell',
      box: 180,
    });
    expect(L.height).toBe(180);
    expect(L.kindFace!.cover!.height).toBeLessThan(L.kindFace!.pic);
  });
});

describe('the poster', () => {
  const film = (fields: Partial<Row> = {}) =>
    item({
      id: 'film',
      type: 'bookmark',
      title: 'Perfect Days (2023) - IMDb',
      source_url: 'https://www.imdb.com/title/tt27503384/',
      source_kind: 'movie',
      source_kind_by: 'page',
      source_facts: { year: 2023 },
      ...fields,
    });

  it('crops a one-sheet to 2:3, then the title and “year · site”', () => {
    const assets = [asset('preview', { width: 600, height: 900 })];
    const { host, frame, height } = draw(film(), { assets, width: 240 });
    expect(host.dataset.face).toBe('poster');
    expect(frame.querySelector('[data-poster="poster"]')).not.toBeNull();
    expect(frame.querySelector('[data-poster-title]')!.textContent).toBe('Perfect Days (2023)');
    expect(frame.textContent).toContain('2023 · IMDb');
    const parts = kindParts('poster', film(), assets, 240);
    expect(parts.pic).toBe(Math.round(240 * POSTER.poster));
    expect(stacked(frame.querySelector<HTMLElement>('[data-face-body="poster"]')!)).toBe(height);
  });

  it('shows a wide picture (a video) as a still with a play mark', () => {
    const clip = film({
      title: 'Wim Wenders on Perfect Days',
      source_url: 'https://www.youtube.com/watch?v=abc',
      type: 'video',
      source_kind: 'video',
      source_facts: null,
      source_published_at: '2024-02-01T00:00:00Z',
    });
    const assets = [asset('preview', { width: 1280, height: 720 })];
    const { frame } = draw(clip, { assets, width: 260 });
    expect(frame.querySelector('[data-poster="still"]')).not.toBeNull();
    expect(frame.querySelector('.face-poster-play')).not.toBeNull();
    expect(kindParts('poster', clip, assets, 260).pic).toBe(Math.round(260 * POSTER.still));
    expect(frame.textContent).toContain('2024 · YouTube');
  });

  it('without a picture: a slate with the title, the year a small kicker over it', () => {
    const { frame, height } = draw(film(), { width: 240 });
    const slate = frame.querySelector('[data-poster="typeset"]')!;
    expect(slate.querySelector('[data-slate-year]')!.textContent).toBe('2023');
    const title = slate.querySelector<HTMLElement>('[data-slate-title]')!;
    expect(title.textContent).toBe('Perfect Days (2023)');
    expect(title.className).toContain('font-display');
    // The year is small; the title is the slate's largest type.
    expect(slate.querySelector('[data-slate-year]')!.className).toContain('text-[10.5px]');
    expect(px(title.style.fontSize)).toBeGreaterThanOrEqual(17);
    expect(stacked(frame.querySelector<HTMLElement>('[data-face-body="poster"]')!)).toBe(height);
    // No year: the title alone, never a lone initial.
    const undated = draw(film({ id: 'undated', source_facts: null }), { width: 240 });
    const bare = undated.frame.querySelector('[data-poster="typeset"]')!;
    expect(bare.querySelector('[data-slate-year]')).toBeNull();
    expect(bare.textContent).toBe('Perfect Days (2023)');
  });

  it('sets its title in the display serif, as the book and the reading card do', () => {
    const assets = [asset('preview', { width: 600, height: 900 })];
    const { frame } = draw(film(), { assets, width: 240 });
    const title = frame.querySelector<HTMLElement>('[data-poster-title]')!;
    expect(title.className).toContain('font-display');
    expect(title.className).toContain(`leading-[${POSTER.line}px]`);
    const bookTitle = draw(
      item({
        id: 'b2',
        type: 'bookmark',
        title: 'Middlemarch',
        source_url: 'https://www.goodreads.com/book/show/1',
        source_kind: 'book',
        source_kind_by: 'page',
      }),
      { width: 240 },
    ).frame.querySelector<HTMLElement>('[data-book-title]')!;
    expect(bookTitle.className).toContain('font-display');
    expect(slateType(240, 300)).toEqual({ size: 25, line: 28, lines: 4 });
    expect(slateType(140, 175).size).toBe(17);
  });
});

describe('the recipe card', () => {
  const dish = (fields: Partial<Row> = {}) =>
    item({
      id: 'dish',
      type: 'bookmark',
      title: 'Brown butter tomato tart',
      source_url: 'https://cooking.nytimes.com/recipes/1',
      source_site_name: 'NYT Cooking',
      source_kind: 'recipe',
      source_kind_by: 'page',
      source_facts: { minutes: 45, ingredients: 9, yield: '6 servings' },
      ...fields,
    });

  it('says “N min · M ingredients · yield”, each part only when known', () => {
    expect(recipeLine(dish())).toBe('45 min · 9 ingredients · 6 servings');
    expect(recipeLine(dish({ source_facts: { ingredients: 1 } }))).toBe('1 ingredient');
    expect(recipeLine(dish({ source_facts: { yield: 'One loaf' } }))).toBe('One loaf');
    expect(recipeLine(dish({ source_facts: null }))).toBeNull();
  });

  it('puts its picture over an index card, and its parts add up', () => {
    const assets = [asset('preview', { width: 1200, height: 900 })];
    const { host, frame, height } = draw(dish(), { assets, width: 260 });
    expect(host.dataset.face).toBe('recipe');
    expect(frame.querySelector('[data-recipe-title]')!.textContent).toBe(
      'Brown butter tomato tart',
    );
    expect(frame.querySelector('[data-recipe-facts]')!.textContent).toBe(
      '45 min · 9 ingredients · 6 servings',
    );
    expect(frame.querySelector('.face-recipe-rule')).not.toBeNull();
    expect(stacked(frame.querySelector<HTMLElement>('[data-face-body="recipe"]')!)).toBe(height);
    expect(kindParts('recipe', dish(), assets, 260).pic).toBe(Math.round(260 / (4 / 3)));
  });

  it('without a picture: the reading card’s kicker, plain room for the hover bar', () => {
    const { frame, height } = draw(dish(), { width: 260 });
    const body = frame.querySelector<HTMLElement>('[data-face-body="recipe"]')!;
    // Its parts add up, the bar's room (at its foot, no ruled lines in it) included.
    expect(stacked(body)).toBe(height);
    const card = frame.querySelector<HTMLElement>('[data-recipe-card]')!;
    expect(card.style.padding).toBe(`${RECIPE.pad}px ${RECIPE.pad}px ${RECIPE.room}px`);
    expect(faceLayout(dish(), [], 260).bar).toBe(8);
    expect(frame.querySelector('[data-recipe-kicker]')!.textContent).toBe('NYT Cooking · 45 min');
    // No decorative arrow in the foot's room: the hover bar takes it (H10, round 3).
    expect(frame.querySelector('[data-reading-arrow], [data-recipe-arrow]')).toBeNull();
    // The time is in the kicker, so the facts say the rest.
    expect(frame.querySelector('[data-recipe-facts]')!.textContent).toBe(
      '9 ingredients · 6 servings',
    );
    expect(recipeRest(dish())).toBe('9 ingredients · 6 servings');
    // The blue rules stop under the facts: no empty ruled lines.
    const lines = frame.querySelector<HTMLElement>('[data-recipe-lines]')!;
    expect(px(lines.style.height)).toBe(RECIPE.metaLine);
    expect(lines.className).not.toContain('bottom-0');
    // Without facts: the kicker names the site, and nothing is ruled.
    const plain = draw(dish({ id: 'plain', source_facts: null }), { width: 260 });
    expect(plain.frame.querySelector('[data-recipe-kicker]')!.textContent).toBe('NYT Cooking');
    expect(plain.frame.querySelector('[data-recipe-facts]')).toBeNull();
    expect(plain.frame.querySelector('[data-recipe-lines]')).toBeNull();
    expect(stacked(plain.frame.querySelector<HTMLElement>('[data-face-body="recipe"]')!)).toBe(
      plain.height,
    );
    // With a picture: no kicker, the facts line as before.
    const pictured = draw(dish({ id: 'pic' }), {
      assets: [asset('preview', { width: 1200, height: 900 })],
    });
    expect(pictured.frame.querySelector('[data-recipe-kicker]')).toBeNull();
  });
});

describe('a kind face in a small box (review finding 5)', () => {
  const long = {
    title: 'A very long title of a thing that goes on and on and on forever more and more',
    source_author: 'Somebody Author',
    body_md: 'a note that the user wrote about this item which is long enough for two lines',
    source_facts: { minutes: 45, ingredients: 9, yield: 'Six generous servings for a party' },
  };
  const tall = [asset('preview', { width: 600, height: 900 })];
  const cases = [
    ['book', 'book'],
    ['poster', 'movie'],
    ['recipe', 'recipe'],
  ] as const;

  it.each(cases)('the %s gives up its note, then title lines, and its parts add up', (face, k) => {
    const row = item({
      id: `small-${face}`,
      type: 'bookmark',
      source_url: 'https://ex.com/a',
      source_kind: k,
      source_kind_by: 'page',
      ...long,
    });
    for (const box of [200, 160, 140, 120]) {
      const p = kindParts(face, row, tall, box, box);
      const least = face === 'book' ? BOOK.inset + MIN_PICTURE.stage : MIN_PICTURE.picture;
      expect(p.height, `${face} ${box}`).toBe(box);
      expect(least + p.words, `${face} ${box}`).toBeLessThanOrEqual(box);
      const content = face === 'book' ? BOOK.inset + p.pic + p.words : p.pic + p.words;
      expect(content, `${face} ${box}`).toBe(box);
      const { frame } = draw(row, { assets: tall, width: box, height: box, fit: 'cell' });
      const body = frame.querySelector<HTMLElement>(`[data-face-body="${face}"]`)!;
      expect(stacked(body), `${face} ${box}`).toBe(box);
      cleanup();
    }
    // A roomy box keeps every part.
    expect(kindParts(face, row, tall, 260, 420).note).not.toBeNull();
    // The note goes before any title line.
    const p160 = kindParts(face, row, tall, 160, 160);
    if (p160.titleLines < kindParts(face, row, tall, 160).titleLines) expect(p160.note).toBeNull();
  });
});

describe('tokens', () => {
  it('the kind faces read their colors from tokens set for light and dark', () => {
    const css = readFileSync(join(__dirname, '../../styles/faces.css'), 'utf8');
    const section = css.slice(css.indexOf('Faces by kind'));
    for (const token of ['--f-scrim', '--f-recipe-rule', '--f-recipe-margin', '--f-book-stage']) {
      expect(section.match(new RegExp(`${token}:`, 'g'))?.length, token).toBeGreaterThanOrEqual(2);
    }
    // A collection page's own light or dark sets them too (review finding 9).
    for (const colors of ['dark', 'light']) {
      const start = section.indexOf(`.page-doc[data-colors='${colors}']`);
      expect(start, colors).toBeGreaterThan(-1);
      const block = section.slice(start, section.indexOf('}', start));
      for (const token of ['--f-scrim', '--f-recipe-rule', '--f-recipe-margin', '--f-book-stage'])
        expect(block, `${colors} ${token}`).toContain(`${token}:`);
    }
    for (const token of ['--f-on-picture', '--f-on-light', '--f-kind-shade'])
      expect(section).toContain(`${token}:`);
    // No raw durations: motion comes from the tokens.
    expect(section).not.toMatch(/\d+ms/);
  });
});

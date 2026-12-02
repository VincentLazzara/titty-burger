// @vitest-environment jsdom
// vitest:site_face (user direction 2026-11-11: saved websites use their metadata). The website
// card, Home face for links: display titles cleaned of counts and repeated site names, the kind
// a page's address or metadata says, the look its picture's role and shape choose, its colors,
// and every look's parts adding up to the height counted before anything loads.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withAiNames } from '@/core/ai_title';
import { asset, draw, item, stacked, stubBrowser } from './card_test_kit';
import { faceLayout, HOME_FACES } from './index';
import {
  chooseLook,
  cleanTitle,
  kindFromUrl,
  luminance,
  pageKind,
  palette,
  siteParts,
  tidyDescription,
} from './site_layout';

beforeEach(() => stubBrowser());
afterEach(() => cleanup());

const px = (v: string) => parseFloat(v) || 0;

describe('display titles', () => {
  it.each([
    ['(5) Facebook', null, 'facebook.com', false, { title: 'Facebook', site: 'Facebook' }],
    [
      'Same Energy | Visual Search Engine',
      null,
      'same.energy',
      true,
      { title: 'Same Energy', tagline: 'Visual Search Engine' },
    ],
    [
      'Awwwards - Website Awards - Best Web Design Trends',
      null,
      'awwwards.com',
      true,
      { title: 'Awwwards', tagline: 'Website Awards – Best Web Design Trends' },
    ],
    [
      'Coded Templates Design Resources • Craftwork',
      null,
      'craftwork.design',
      false,
      { title: 'Coded Templates Design Resources', site: 'Craftwork' },
    ],
    [
      'Finials, Knobs, Tassels, Caps – Antique Lamp Supply',
      null,
      'antiquelampsupply.com',
      false,
      { title: 'Finials, Knobs, Tassels, Caps', site: 'Antique Lamp Supply' },
    ],
    [
      'Physically Controllable Relighting of Photographs – Yağız Aksoy',
      null,
      'yaksoy.github.io',
      false,
      { title: 'Physically Controllable Relighting of Photographs', site: 'Yağız Aksoy' },
    ],
    [
      'history of the entire world, i guess - YouTube',
      null,
      'youtube.com',
      false,
      { title: 'history of the entire world, i guess' },
    ],
    [
      'GitHub - excalidraw/excalidraw: Virtual whiteboard',
      null,
      'github.com',
      false,
      { title: 'excalidraw/excalidraw', tagline: 'Virtual whiteboard', site: 'GitHub' },
    ],
    [
      'Ada on X: "Light is the first thing a room says." / X',
      null,
      'x.com',
      false,
      { title: 'Light is the first thing a room says.', author: 'Ada' },
    ],
    [
      'Maya (@maya.ink) • Instagram photos and videos',
      null,
      'instagram.com',
      false,
      { title: 'Maya', tagline: '@maya.ink' },
    ],
    [
      'A page about lamps',
      'Example',
      'example.com',
      false,
      { title: 'A page about lamps', tagline: null, site: null },
    ],
  ])('%s', (raw, site, h, home, want) => {
    expect(cleanTitle(raw, site, h, home)).toMatchObject(want);
  });

  it('never returns an empty title', () => {
    expect(cleanTitle('  ', null, 'a.com').title).toBe('');
    expect(cleanTitle('[3] ', null, 'a.com').title).toBe('');
    expect(cleanTitle('Lamps | ', null, 'a.com').title).toBe('Lamps |');
  });

  it('drops descriptions that are links or repeat the title', () => {
    expect(tidyDescription('http://a.com http://b.com: more', 'T', 'S')).toBeNull();
    expect(
      tidyDescription(
        'Virtual whiteboard - excalidraw/excalidraw',
        'excalidraw/excalidraw',
        'GitHub',
      ),
    ).toBe('Virtual whiteboard');
    expect(tidyDescription('Plan and build products', 'Linear', 'Linear')).toBe(
      'Plan and build products',
    );
  });
});

describe('page kinds and looks', () => {
  const u = (s: string) => new URL(s);
  it('reads the kind from the address for old saves', () => {
    expect(kindFromUrl(u('https://www.youtube.com/watch?v=x'))).toBe('video');
    expect(kindFromUrl(u('https://youtu.be/x'))).toBe('video');
    expect(kindFromUrl(u('https://github.com/a/b'))).toBe('code');
    expect(kindFromUrl(u('https://github.com/features/actions'))).toBeNull();
    expect(kindFromUrl(u('https://github.com/octocat'))).toBe('profile');
    expect(kindFromUrl(u('https://www.instagram.com/1day1architect/'))).toBe('profile');
    expect(kindFromUrl(u('https://www.instagram.com/explore/'))).toBeNull();
    expect(kindFromUrl(u('https://x.com/a/status/1'))).toBe('post');
    expect(kindFromUrl(u('https://www.imdb.com/title/tt1/'))).toBe('movie');
    expect(kindFromUrl(u('https://example.com/'))).toBeNull();
  });

  it('prefers the kind the page said, unless it only said website', () => {
    const base = { type: 'bookmark', source_url: 'https://www.youtube.com/watch?v=x' };
    expect(pageKind(item({ ...base, source_kind: 'music' }))).toBe('music');
    expect(pageKind(item({ ...base, source_kind: 'website' }))).toBe('video');
    expect(pageKind(item({ type: 'article', source_url: 'https://a.com/x' }))).toBe('article');
    expect(pageKind(item({ type: 'bookmark', source_url: 'https://a.com/x' }))).toBe('website');
  });

  it('chooses a look from the picture’s role and shape', () => {
    const shot = asset('screenshot', { width: 1600, height: 1000 });
    const wide = asset('preview', { width: 1200, height: 630 });
    const tall = asset('preview', { width: 600, height: 900 });
    const square = asset('preview', { width: 500, height: 500 });
    const icon = asset('icon', { width: 180, height: 180 });
    expect(chooseLook('website', shot, icon)).toBe('screenshot');
    expect(chooseLook('video', shot, icon)).toBe('video');
    expect(chooseLook('video', wide, icon)).toBe('video');
    expect(chooseLook('website', wide, icon)).toBe('hero');
    expect(chooseLook('movie', tall, icon)).toBe('poster');
    expect(chooseLook('website', square, null)).toBe('poster');
    expect(chooseLook('profile', square, null)).toBe('avatar');
    expect(chooseLook('website', null, icon)).toBe('tile');
    expect(chooseLook('website', null, null)).toBe('cover');
  });

  it('is the Home face of links', () => expect(HOME_FACES.link).toBe('site'));
});

describe('colors', () => {
  it('uses a real theme color, else the brand’s, else a steady color for the host', () => {
    const teal = palette(item({ source_url: 'https://a.com', source_theme_color: '#1f6f5c' }));
    const white = palette(item({ source_url: 'https://a.com', source_theme_color: '#ffffff' }));
    const again = palette(item({ source_url: 'https://a.com' }));
    expect(teal.base).not.toBe(white.base);
    expect(white).toEqual(again);
    const imdb = palette(item({ source_url: 'https://www.imdb.com/title/tt1/' }));
    expect(imdb.ink).toBe('dark');
    expect(luminance(imdb.base)).toBeGreaterThan(0.42);
    const fb = palette(item({ source_url: 'https://www.facebook.com/' }));
    expect(fb.ink).toBe('light');
  });
});

describe('heights', () => {
  const page = (fields: Record<string, unknown> = {}) =>
    item({
      type: 'bookmark',
      title: 'Bauhaus - Wikipedia',
      source_url: 'https://en.wikipedia.org/wiki/Bauhaus',
      source_description:
        'The Staatliches Bauhaus was a German art school operational from 1919 to 1933.',
      ...fields,
    });
  const cases: [string, Record<string, unknown>, ReturnType<typeof asset>[]][] = [
    ['screenshot', {}, [asset('screenshot', { width: 1600, height: 1000 })]],
    [
      'screenshot',
      { source_author: 'Sarah Perez', source_facts: { word_count: 1400 } },
      [asset('screenshot', { width: 1600, height: 2400 }), asset('icon', { width: 180 })],
    ],
    [
      'video',
      { type: 'video', source_url: 'https://youtu.be/x', source_facts: { duration: 245 } },
      [asset('preview', { width: 1280, height: 720 })],
    ],
    ['hero', {}, [asset('preview', { width: 1200, height: 630 })]],
    ['poster', {}, [asset('preview', { width: 600, height: 900 })]],
    [
      'avatar',
      { source_url: 'https://www.instagram.com/someone/' },
      [asset('preview', { width: 150, height: 150 })],
    ],
    ['tile', {}, [asset('icon', { width: 180, height: 180 })]],
    ['cover', {}, []],
  ];
  it.each(cases)(
    '%s: its parts add up to the counted height, with and without a note',
    (look, fields, assets) => {
      for (const body_md of [null, 'Read this before the trip, for the light in the stairwell.']) {
        for (const width of [180, 260, 400]) {
          const row = page({ ...fields, body_md });
          const L = faceLayout(row, assets, width);
          expect(L.face).toBe('site');
          expect(L.site?.look).toBe(look);
          const { frame, height } = draw(row, { assets, width });
          expect(height).toBe(L.height);
          const body = frame.querySelector<HTMLElement>('[data-face-body="site"]')!;
          const root = body.firstElementChild as HTMLElement;
          expect(Math.abs(stacked(root) - L.height), `${look}@${width}`).toBeLessThanOrEqual(1);
          if (body_md) expect(frame.querySelector('[data-note-snippet]')).not.toBeNull();
          cleanup();
        }
      }
    },
  );

  it('fits a box by giving the panel what the words leave', () => {
    const assets = [asset('preview', { width: 1200, height: 630 })];
    const free = siteParts(page(), assets, 260);
    const boxed = siteParts(page(), assets, 260, free.height - 40);
    expect(boxed.height).toBe(free.height - 40);
    expect(boxed.panel).toBe(free.panel - 40);
    expect(siteParts(page(), [], 260, 500).height).toBe(500);
  });

  it('the tile is one flat panel: no blended grain, masked dots or hover zoom (WP-10.58)', () => {
    for (const [width, small] of [
      [180, false],
      [32, true],
    ] as const) {
      const { frame } = draw(page(), { assets: [asset('icon', { width, height: width })] });
      const panel = frame.querySelector<HTMLElement>('[data-look="tile"][data-panel="icon"]')!;
      expect(panel).not.toBeNull();
      const layers = [...panel.querySelectorAll<HTMLElement>('*')];
      expect(layers.some((e) => /mix-blend/.test(e.className) || e.style.maskImage)).toBe(false);
      expect(panel.querySelector('.card-img')).toBeNull();
      // A favicon keeps its own small size in the tile.
      expect(panel.querySelector('.p-3') !== null, `${width}px icon`).toBe(small);
      cleanup();
    }
    const { frame } = draw(page(), { assets: [] });
    const cover = frame.querySelector<HTMLElement>('[data-panel="cover"]')!;
    expect(
      [...cover.querySelectorAll<HTMLElement>('*')].some((e) => /mix-blend/.test(e.className)),
    ).toBe(false);
  });

  describe('the screenshot cover (approved 2026-11-14)', () => {
    const shot = asset('screenshot', { width: 1600, height: 2400 });
    const icon = asset('icon', { width: 180, height: 180 });
    const article = (fields: Record<string, unknown> = {}) =>
      page({
        source_url: 'https://techcrunch.com/2026/11/13/startups/',
        source_site_name: 'TechCrunch',
        title: 'Startups are raising again',
        ...fields,
      });

    it('shows the top of the page full bleed at 16:10, with no window drawn round it', () => {
      for (const width of [180, 296, 400]) {
        const L = faceLayout(article(), [shot, icon], width);
        expect(L.site?.look).toBe('screenshot');
        expect(L.picTop).toBe(0);
        expect(L.picFit).toBe('top');
        expect(L.pic).toBe(Math.round((width * 10) / 16));
        // The hover bar rides the picture's foot, over no words.
        expect(L.bar).toBe(L.height - L.pic + 8);
        const { frame } = draw(article(), { assets: [shot, icon], width });
        const panel = frame.querySelector<HTMLElement>('[data-panel="screenshot"]')!;
        expect(panel.style.height).toBe(`${L.pic}px`);
        // Full bleed: the face has no inset padding around the picture.
        const root = frame.querySelector<HTMLElement>('[data-face-body="site"]')!
          .firstElementChild as HTMLElement;
        expect(root.style.padding).toBe('');
        expect(root.firstElementChild).toBe(panel);
        // No browser chrome (traffic lights, address bar), no hover zoom, no blend or mask.
        expect(panel.querySelector('.rounded-full:not([data-site-chip])')).toBeNull();
        expect(panel.querySelector('.card-img')).toBeNull();
        const layers = [...panel.querySelectorAll<HTMLElement>('*')];
        expect(layers.some((e) => /mix-blend|backdrop-blur/.test(e.className))).toBe(false);
        expect(layers.some((e) => e.style.maskImage)).toBe(false);
        cleanup();
      }
    });

    it('puts the site’s icon and address on a chip at the picture’s foot', () => {
      const { frame } = draw(article(), { assets: [shot, icon], width: 296 });
      const chip = frame.querySelector<HTMLElement>('[data-panel="screenshot"] [data-site-chip]')!;
      expect(chip.className).toMatch(/\bface-site-chip\b/);
      expect(chip.className).toMatch(/\babsolute\b/);
      expect(chip.className).toMatch(/\bbottom-2\.5\b/);
      expect(chip.className).toMatch(/\bleft-2\.5\b/);
      expect(chip.textContent).toBe('techcrunch.com');
    });

    it('leads its words with "author · N min read" when the page has facts, else the site', () => {
      const facts = article({ source_author: 'Sarah Perez', source_facts: { word_count: 1400 } });
      const { frame } = draw(facts, { assets: [shot, icon], width: 296 });
      const line = frame.querySelector<HTMLElement>('[data-byline]')!;
      expect(line.textContent).toBe('Sarah Perez · 6 min read');
      cleanup();
      const minutes = article({ source_facts: { minutes: 4 } });
      expect(siteParts(minutes, [shot], 296).byline).toBe('4 min read');
      const plain = draw(article(), { assets: [shot, icon], width: 296 }).frame;
      expect(plain.querySelector('[data-byline]')).toBeNull();
      const root = plain.querySelector<HTMLElement>('[data-face-body="site"]')!
        .firstElementChild as HTMLElement;
      const words = root.children[1] as HTMLElement;
      expect(words.firstElementChild?.textContent).toBe('TechCrunch');
      // Then the title, semibold, and the description in at most two lines.
      expect(words.children[1].className).toMatch(/\bfont-semibold\b/);
      expect(words.children[1].textContent).toBe('Startups are raising again');
      const desc = words.querySelector('p')!;
      expect(desc.className).toMatch(/\bline-clamp-2\b|\btruncate\b/);
      expect(siteParts(article(), [shot], 296).descLines).toBeLessThanOrEqual(2);
    });

    it('is the page screenshot even beside a preview image (LIB-15)', () => {
      const preview = asset('preview', { width: 1200, height: 630 });
      expect(siteParts(article(), [preview, shot, icon], 296).look).toBe('screenshot');
      expect(siteParts(article(), [preview, icon], 296).look).toBe('hero');
      expect(siteParts(article(), [icon], 296).look).toBe('tile');
    });

    it('lets the chip step aside for the hover bar, with no blur or blend (faces.css)', () => {
      const css = readFileSync(join(import.meta.dirname, '../../styles/faces.css'), 'utf8');
      const at = css.indexOf('.face-site-chip {');
      const rule = css.slice(at, css.indexOf('}', at));
      expect(rule).not.toMatch(/backdrop-filter|mix-blend|mask/);
      // It fades while the bar is up: under the pointer, and on touch for a held or selected
      // card, the only times a touch screen shows the bar (round 3, H4).
      expect(css).toMatch(/@media \(hover: hover\) \{\s*\.card-host:hover :is\(\.face-site-chip/);
      expect(css).toMatch(
        /@media \(hover: none\) \{\s*\.card-host:is\(\[data-held\], \[aria-selected='true'\]\)\s*:is\(\.face-site-chip/,
      );
      expect(css).not.toMatch(/@container \(max-width: \d+px\) \{\s*\.face-site-chip/);
    });
  });

  it('shows the running time of a video', () => {
    const row = page({
      type: 'video',
      source_url: 'https://youtu.be/x',
      source_facts: { duration: 3723.4 },
    });
    const { frame } = draw(row, { assets: [asset('preview', { width: 1280, height: 720 })] });
    expect(frame.textContent).toContain('1:02:03');
    expect(px('0')).toBe(0);
  });
});

describe('AI names (WP-10.44)', () => {
  const saved = item({
    type: 'bookmark',
    title: 'Same Energy | Visual Search Engine',
    source_url: 'https://same.energy/',
    source_domain: 'same.energy',
    source_description:
      'Same Energy is a visual search engine. Same Energy | Same Energy | Same Energy',
  });
  const named = (facts: Record<string, unknown> | null) =>
    withAiNames(
      [saved],
      [
        {
          id: saved.id,
          ai_title: 'Same Energy',
          ai_basis: saved.title,
          ai_facts: facts,
          ai_model: 'claude-haiku-5-5',
        },
      ],
    )[0];

  it('shows the AI name and its summary in place of the description', () => {
    const parts = siteParts(
      named({ summary: 'A visual search engine that finds images by how they look.' }),
      [],
      260,
    );
    expect(parts.title).toBe('Same Energy');
    expect(parts.description).toBe('A visual search engine that finds images by how they look.');
  });

  it('keeps the saved title’s tagline when the model gave no summary', () => {
    const parts = siteParts(named(null), [], 260);
    expect(parts.title).toBe('Same Energy');
    expect(parts.description).not.toBeNull();
  });

  it('shows the saved title once the user typed their own', () => {
    const typed = withAiNames(
      [{ ...saved, title: 'My search engine' }],
      [
        {
          id: saved.id,
          ai_title: 'Same Energy',
          ai_basis: saved.title,
          ai_facts: { summary: 'x y z' },
        },
      ],
    )[0];
    const parts = siteParts(typed, [], 260);
    expect(parts.title).toBe('My search engine');
    expect(parts.description).not.toBe('x y z');
  });
});

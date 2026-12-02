// vitest:page_meta (WP-10.12, LIB-15, CAP-03): the page head reader on recorded heads (a news
// article, a SaaS homepage, a page with only a favicon, a page with a <base> and relative URLs):
// title, description, site name, theme color, canonical, preview images and icons; the manifest's
// icons; the head the injected function sends parses like the page; the best icon.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseIcon, needsManifest } from '../background/link_preview';
import {
  headDocument,
  normalizeColor,
  parseManifest,
  parsePageMeta,
  readPageHead,
  type PageMeta,
} from './page_meta';

const FIXTURES = new URL('./fixtures/page_meta/', import.meta.url);
const html = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8');
const doc = (name: string, url: string) => new JSDOM(html(name), { url }).window.document;

const NEWS = 'https://www.harbourledger.example/business/2026/nov/07/walnut-prices-mills-close';
const SAAS = 'https://ledgerly.example/';
const PLAIN = 'http://woodworking.example/notes/walnut-table.html';
const RELATIVE = 'https://fieldnotes.example/blog/posts/oiling-walnut?ref=home';

afterEach(() => vi.unstubAllGlobals());

describe('parsePageMeta', () => {
  it('reads a news article: identity, the secure og:image once with its size, every icon', () => {
    const meta = parsePageMeta(doc('news_article.html', NEWS), NEWS);
    const image =
      'https://i.harbourledger.example/img/media/9f2c/master/2400.jpg?width=1200&quality=85&auto=format&fit=crop&s=4be1';
    const icons = 'https://assets.harbourledger.example/static/frontend/icons';
    expect(meta).toEqual<PageMeta>({
      url: NEWS,
      title: 'Walnut prices climb as mills close',
      description:
        "Three of the region's last hardwood mills shut this winter. Furniture makers say walnut now costs twice what it did in 2024 & supply is thin.",
      siteName: 'The Harbour Ledger',
      themeColor: '#052962',
      canonical: NEWS,
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          type: null,
          alt: 'Stacked walnut boards in a timber yard',
        },
      ],
      videos: [],
      icons: [
        {
          url: `${icons}/favicon-32x32.png`,
          rel: 'icon',
          sizes: [32],
          any: false,
          type: 'image/png',
        },
        {
          url: `${icons}/homescreen/apple-touch-icon-152.png`,
          rel: 'apple-touch-icon',
          sizes: [152],
          any: false,
          type: null,
        },
        {
          url: `${icons}/homescreen/apple-touch-icon-180.png`,
          rel: 'apple-touch-icon',
          sizes: [180],
          any: false,
          type: null,
        },
        { url: `${icons}/pinned.svg`, rel: 'mask-icon', sizes: [], any: false, type: null },
      ],
      manifest: 'https://www.harbourledger.example/manifest.json',
    });
  });

  it('reads a SaaS homepage: application-name, the first theme color, svg and png icons', () => {
    const meta = parsePageMeta(doc('saas_home.html', SAAS), SAAS);
    expect(meta).toMatchObject({
      title: 'Ledgerly – Plan and track the work that matters',
      description:
        'Ledgerly is the planning tool for product teams. Issues, projects and roadmaps in one fast app.',
      siteName: 'Ledgerly',
      themeColor: '#f7f8f8',
      canonical: null,
      manifest: 'https://ledgerly.example/site.webmanifest',
    });
    expect(meta.images.map((i) => i.url)).toEqual([
      'https://ledgerly.example/static/og/home.jpg',
      'https://cdn.ledgerly.example/og/home-twitter.jpg',
    ]);
    expect(meta.icons).toEqual([
      {
        url: 'https://ledgerly.example/favicon.svg',
        rel: 'icon',
        sizes: [],
        any: false,
        type: 'image/svg+xml',
      },
      {
        url: 'https://ledgerly.example/favicon-32.png',
        rel: 'icon',
        sizes: [32],
        any: false,
        type: 'image/png',
      },
      {
        url: 'https://ledgerly.example/apple-touch-icon.png',
        rel: 'apple-touch-icon',
        sizes: [],
        any: false,
        type: null,
      },
    ]);
  });

  it('reads a page with only a title and a favicon', () => {
    expect(parsePageMeta(doc('favicon_only.html', PLAIN), PLAIN)).toEqual<PageMeta>({
      url: PLAIN,
      title: 'Restoring an old walnut table',
      description: null,
      siteName: null,
      themeColor: null,
      canonical: null,
      images: [],
      videos: [],
      icons: [
        {
          url: 'http://woodworking.example/notes/favicon.ico',
          rel: 'icon',
          sizes: [],
          any: false,
          type: null,
        },
      ],
      manifest: null,
    });
  });

  it('resolves relative URLs against <base>, reads rgb() colors and og tags in the body', () => {
    const meta = parsePageMeta(doc('relative_urls.html', RELATIVE), RELATIVE);
    expect(meta).toMatchObject({
      title: 'Oiling a walnut table: what I learned',
      description: 'Hard wax oil or Danish oil? A side-by-side test on two walnut tops.',
      siteName: 'Field Notes',
      themeColor: '#10b981',
      canonical: 'https://fieldnotes.example/blog/posts/oiling-walnut',
      manifest: 'https://fieldnotes.example/blog/manifest.json',
    });
    expect(meta.images).toEqual([
      {
        url: 'https://fieldnotes.example/blog/images/oiling/cover.jpg',
        width: 1600,
        height: 900,
        type: null,
        alt: null,
      },
      {
        url: 'https://static.fieldnotes.example/share/default.png',
        width: null,
        height: null,
        type: null,
        alt: null,
      },
      {
        url: 'https://fieldnotes.example/blog/images/oiling/late.jpg',
        width: null,
        height: null,
        type: null,
        alt: null,
      },
    ]);
    expect(meta.icons.map((i) => [i.rel, i.url, i.sizes])).toEqual([
      ['icon', 'https://fieldnotes.example/icons/favicon.ico', [16, 32]],
      ['icon', 'https://fieldnotes.example/icons/icon-192.png', [192]],
      ['apple-touch-icon', 'https://fieldnotes.example/icons/touch.png', []],
    ]);
  });

  it('drops script and blob URLs, keeps a data: icon, and clips nothing it should keep', () => {
    const page = new JSDOM(
      `<head>
        <meta property="og:image" content="javascript:alert(1)">
        <meta property="og:image" content="blob:https://x.example/1">
        <meta property="og:image" content="  ">
        <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
        <link rel="icon" href="javascript:void(0)">
        <link rel="icon">
        <meta name="theme-color" content="not a color">
        <meta name="description" content="   ">
        <meta property="og:description" content="From og">
      </head>`,
      { url: 'https://x.example/a' },
    ).window.document;
    const meta = parsePageMeta(page, 'https://x.example/a');
    expect(meta.images).toEqual([]);
    expect(meta.icons.map((i) => i.url)).toEqual([
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
    ]);
    expect(meta.themeColor).toBeNull();
    expect(meta.description).toBe('From og');
    expect(meta.title).toBeNull();
  });

  it('reads og:video files with their structured properties, then twitter:player:stream', () => {
    const url = 'https://clips.example.com/watch/42';
    const page = new JSDOM(
      `<!doctype html><html><head>
        <meta property="og:video" content="https://www.youtube.com/embed/abc">
        <meta property="og:video:type" content="text/html">
        <meta property="og:video" content="http://cdn.clips.example.com/42.mp4">
        <meta property="og:video:secure_url" content="https://cdn.clips.example.com/42.mp4">
        <meta property="og:video:type" content="video/mp4">
        <meta property="og:video:width" content="1280">
        <meta property="og:video:height" content="720">
        <meta name="twitter:player:stream" content="/media/42.webm">
        <meta name="twitter:player:stream:content_type" content="video/webm; codecs=vp9">
        <meta name="twitter:player:stream" content="https://cdn.clips.example.com/42.mp4">
      </head><body></body></html>`,
      { url },
    ).window.document;
    expect(parsePageMeta(page, url).videos).toEqual([
      {
        url: 'https://cdn.clips.example.com/42.mp4',
        type: 'video/mp4',
        width: 1280,
        height: 720,
      },
      {
        url: 'https://clips.example.com/media/42.webm',
        type: 'video/webm; codecs=vp9',
        width: null,
        height: null,
      },
    ]);
  });
});

describe('normalizeColor', () => {
  it('turns hex, rgb() and common names into #rrggbb, and anything else into null', () => {
    expect(normalizeColor('#ABC')).toBe('#aabbcc');
    expect(normalizeColor(' #0A0B0C ')).toBe('#0a0b0c');
    expect(normalizeColor('#0a0b0cff')).toBe('#0a0b0c');
    expect(normalizeColor('#abcd')).toBe('#aabbcc');
    expect(normalizeColor('rgb(16, 185, 129)')).toBe('#10b981');
    expect(normalizeColor('rgba(255,0,0,0.5)')).toBe('#ff0000');
    expect(normalizeColor('rgb(100% 0% 50%)')).toBe('#ff0080');
    expect(normalizeColor('White')).toBe('#ffffff');
    expect(normalizeColor('transparent')).toBeNull();
    expect(normalizeColor('rgb(300, 0, 0)')).toBeNull();
    expect(normalizeColor('#12345')).toBeNull();
    expect(normalizeColor('var(--brand)')).toBeNull();
    expect(normalizeColor(null)).toBeNull();
  });
});

describe('parseManifest', () => {
  it('reads the name, theme color and icons, resolved against the manifest URL', () => {
    const json = JSON.parse(html('site.webmanifest')) as unknown;
    const manifest = parseManifest(json, 'https://ledgerly.example/site.webmanifest');
    expect(manifest).toEqual({
      name: 'Ledgerly',
      shortName: 'Ledgerly',
      themeColor: '#5e6ad2',
      icons: [
        {
          url: 'https://ledgerly.example/icons/maskable-512.png',
          rel: 'manifest',
          sizes: [512],
          any: false,
          type: 'image/png',
          purpose: ['maskable'],
        },
        {
          url: 'https://ledgerly.example/icons/icon-192.png',
          rel: 'manifest',
          sizes: [192],
          any: false,
          type: 'image/png',
          purpose: ['any'],
        },
        {
          url: 'https://cdn.ledgerly.example/icons/icon-512.png',
          rel: 'manifest',
          sizes: [512],
          any: false,
          type: 'image/png',
          purpose: ['any', 'maskable'],
        },
        {
          url: 'data:image/png;base64,AAAA',
          rel: 'manifest',
          sizes: [48],
          any: false,
          type: null,
          purpose: ['any'],
        },
      ],
    });
  });

  it('gives an empty manifest for JSON that is not one', () => {
    for (const bad of [null, 'x', 3, [], { icons: 'nope', name: 7 }]) {
      expect(parseManifest(bad, 'https://x.example/m.json')).toEqual({
        name: null,
        shortName: null,
        themeColor: null,
        icons: [],
      });
    }
  });
});

describe('readPageHead', () => {
  function inPage(name: string, url: string) {
    const window = new JSDOM(html(name), { url }).window;
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('devicePixelRatio', 2);
    vi.stubGlobal('DOMParser', window.DOMParser);
  }

  it('sends the head elements, and the background parses them like the whole page', () => {
    for (const [name, url] of [
      ['news_article.html', NEWS],
      ['saas_home.html', SAAS],
      ['favicon_only.html', PLAIN],
      ['relative_urls.html', RELATIVE],
    ]) {
      inPage(name, url);
      const head = readPageHead();
      expect(head).toMatchObject({ url, viewportWidth: 1280, dpr: 2 });
      expect(head.html).not.toContain('<script');
      expect(head.html).not.toContain('<h1');
      expect(parsePageMeta(headDocument(head), head.url)).toEqual(
        parsePageMeta(doc(name, url), url),
      );
    }
  });

  it('runs on its own: executeScript sends only the function source', () => {
    inPage('saas_home.html', SAAS);
    const copy = new Function(`return (${readPageHead.toString()})();`) as typeof readPageHead;
    expect(copy().html).toBe(readPageHead().html);
  });

  it('keeps the live title, skips tags it does not read and caps what it sends', () => {
    const window = new JSDOM(
      '<head><title>Old</title><meta name="description" content="Kept"></head>',
      { url: SAAS },
    ).window;
    window.document.title = 'Live title';
    for (let i = 0; i < 4000; i++) {
      const filler = window.document.createElement('meta');
      filler.setAttribute('itemprop', 'price');
      filler.setAttribute('content', String(i));
      const alt = window.document.createElement('meta');
      alt.setAttribute('property', 'og:image:alt');
      alt.setAttribute('content', 'x'.repeat(200));
      window.document.body.append(filler, alt);
    }
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('devicePixelRatio', 1);
    const head = readPageHead();
    expect(head.title).toBe('Live title');
    expect(head.html.startsWith('<meta name="description" content="Kept">')).toBe(true);
    expect(head.html).not.toContain('itemprop');
    expect(head.html.length).toBeLessThanOrEqual(256 * 1024);
    expect(head.html.length).toBeGreaterThan(200 * 1024);
  });

  it('skips one element over the cap and still sends the ones after it', () => {
    // A large inline SVG favicon before the page's description, preview image and site name.
    const svg = `data:image/svg+xml,${encodeURIComponent(`<svg>${'<g/>'.repeat(90_000)}</svg>`)}`;
    const window = new JSDOM(
      `<head><title>Big icon</title><link rel="icon" href="${svg}">
       <meta name="description" content="After the icon">
       <meta property="og:image" content="https://cdn.example/og.png">
       <meta property="og:site_name" content="Example"></head>`,
      { url: SAAS },
    ).window;
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('devicePixelRatio', 1);
    const head = readPageHead();
    expect(head.html).not.toContain('rel="icon"');
    expect(head.html).toContain('content="After the icon"');
    expect(head.html).toContain('content="https://cdn.example/og.png"');
    expect(head.html).toContain('content="Example"');
  });
});

describe('chooseIcon', () => {
  it('prefers the largest apple-touch-icon, then a large PNG, then SVG, then /favicon.ico', () => {
    const meta = parsePageMeta(doc('news_article.html', NEWS), NEWS);
    const icons = 'https://assets.harbourledger.example/static/frontend/icons';
    expect(needsManifest(meta.icons)).toBe(false);
    expect(chooseIcon(meta.icons, [], NEWS)).toEqual([
      `${icons}/homescreen/apple-touch-icon-180.png`,
      `${icons}/homescreen/apple-touch-icon-152.png`,
      `${icons}/favicon-32x32.png`,
      `${icons}/pinned.svg`,
      'https://www.harbourledger.example/favicon.ico',
    ]);
    const saas = parsePageMeta(doc('saas_home.html', SAAS), SAAS);
    expect(chooseIcon(saas.icons, [], SAAS)).toEqual([
      'https://ledgerly.example/apple-touch-icon.png',
      'https://ledgerly.example/favicon.svg',
      'https://ledgerly.example/favicon-32.png',
      'https://ledgerly.example/favicon.ico',
    ]);
    const relative = parsePageMeta(doc('relative_urls.html', RELATIVE), RELATIVE);
    expect(chooseIcon(relative.icons, [], RELATIVE).slice(0, 2)).toEqual([
      'https://fieldnotes.example/icons/touch.png',
      'https://fieldnotes.example/icons/icon-192.png',
    ]);
  });

  it('uses manifest icons when the page has no large icon, "any" before "maskable"', () => {
    const plain = parsePageMeta(doc('favicon_only.html', PLAIN), PLAIN);
    expect(needsManifest(plain.icons)).toBe(true);
    const manifest = parseManifest(
      JSON.parse(html('site.webmanifest')),
      'https://ledgerly.example/site.webmanifest',
    );
    expect(chooseIcon(plain.icons, manifest.icons, PLAIN)).toEqual([
      'https://cdn.ledgerly.example/icons/icon-512.png',
      'https://ledgerly.example/icons/icon-192.png',
      'https://ledgerly.example/icons/maskable-512.png',
      'http://woodworking.example/notes/favicon.ico',
      'data:image/png;base64,AAAA',
      'http://woodworking.example/favicon.ico',
    ]);
    expect(chooseIcon([], [], 'https://x.example/a/b')).toEqual(['https://x.example/favicon.ico']);
  });
});

// The reading snapshot and the video rule (WP-2.20) on the e2e fixture pages, in jsdom.
import { readFileSync } from 'node:fs';
import DOMPurify, { type WindowLike } from 'dompurify';
import { JSDOM } from 'jsdom';
import { describe, expect, test } from 'vitest';
import { captureReading } from './snapshot';
import { videoSite } from './video';

const PAGES = new URL('../../../e2e/fixtures/pages/reading/', import.meta.url);

function page(name: string) {
  const dom = new JSDOM(readFileSync(new URL(name, PAGES), 'utf8'), {
    url: `http://fixture.test/reading/${name}`,
  });
  return { doc: dom.window.document, purify: DOMPurify(dom.window as unknown as WindowLike) };
}

describe('captureReading', () => {
  test('an article becomes a sanitized snapshot document; the page is not changed', () => {
    const { doc, purify } = page('article.html');
    const before = doc.documentElement.outerHTML;
    const capture = captureReading(doc, purify);
    expect(doc.documentElement.outerHTML).toBe(before);
    expect(capture.reason).toBeNull();
    expect(capture.title).toBe('How to restore a walnut side table');
    expect(capture.byline).toBe('Ada Fixture');
    const html = capture.html!;
    expect(capture.bytes).toBe(new TextEncoder().encode(html).length);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    for (let i = 1; i <= 6; i++) {
      const word = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX'][i - 1];
      expect(html).toContain(`FIXTURE-PARAGRAPH-${word}`);
    }
    expect(html).toContain('<base href="http://fixture.test/reading/article.html">');
    expect(html).toContain('<meta name="author" content="Ada Fixture">');
    expect(html).toContain('src="http://fixture.test/images/table.svg"');
    expect(html).toContain('href="https://example.com/wax-guide"');
    expect(html).not.toMatch(/<script|<iframe|<form|<style|<input|<button/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toContain('FIXTURE-SCRIPT-TEXT');
    expect(html).not.toContain('menu entry');
    expect(html).not.toContain('Footer:');
  });

  test('a page that is not readerable gives no snapshot', () => {
    const { doc, purify } = page('short.html');
    expect(captureReading(doc, purify)).toEqual({
      html: null,
      reason: 'not_readerable',
      bytes: 0,
      title: 'Fixture: link list',
      byline: null,
    });
  });

  test('a snapshot over the size limit is not kept', () => {
    const { doc, purify } = page('article.html');
    const capture = captureReading(doc, purify, 1000);
    expect(capture.html).toBeNull();
    expect(capture.reason).toBe('too_large');
    expect(capture.bytes).toBeGreaterThan(1000);
  });
});

describe('videoSite', () => {
  test.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42s', 'youtube'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://youtu.be/dQw4w9WgXcQ', 'youtube'],
    ['https://www.youtube.com/shorts/abcdEFGH123', 'youtube'],
    ['https://www.youtube.com/live/abcdEFGH123', 'youtube'],
    ['https://vimeo.com/76979871', 'vimeo'],
    ['https://vimeo.com/76979871/0a1b2c3d4e', 'vimeo'],
    ['https://vimeo.com/channels/staffpicks/76979871', 'vimeo'],
    ['https://vimeo.com/groups/shortfilms/videos/76979871', 'vimeo'],
    ['https://player.vimeo.com/video/76979871', 'vimeo'],
    ['https://www.youtube.com/', null],
    ['https://www.youtube.com/watch', null],
    ['https://www.youtube.com/playlist?list=PL123', null],
    ['https://www.youtube.com/@channel', null],
    ['https://www.youtube.com/results?search_query=walnut', null],
    ['https://vimeo.com/', null],
    ['https://vimeo.com/channels/staffpicks', null],
    ['https://example.com/watch?v=dQw4w9WgXcQ', null],
    ['https://notyoutube.com/watch?v=dQw4w9WgXcQ', null],
    ['ftp://youtube.com/watch?v=dQw4w9WgXcQ', null],
    ['not a url', null],
  ])('%s → %s', (url, site) => {
    expect(videoSite(url)).toBe(site);
  });
});

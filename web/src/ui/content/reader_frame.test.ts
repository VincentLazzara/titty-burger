// @vitest-environment jsdom
// vitest:reader_frame (WP-10.6): saved HTML loses scripts, handlers and foreign images; images
// come from the cache; the frame has no allow-scripts and no allow-same-origin.
import { describe, expect, it } from 'vitest';
import {
  articleImageIds,
  isRecipeBlock,
  READER_FONTS,
  readerDocument,
  READER_SANDBOX,
} from './reader';

const style = { ink: '#111', muted: '#666', bg: '#fff', accent: '#00f', font: 'serif' };
const A = '0192f1e2-0000-7000-8000-000000000001';
const B = '0192f1e2-0000-7000-8000-000000000002';

describe('reader frame', () => {
  const html = `<h1 onclick="steal()">Title</h1>
    <script>fetch('/x')</script>
    <p>Text <a href="javascript:alert(1)">bad</a> <a href="https://example.com/a">good</a></p>
    <img src="saver-asset://${A}" onerror="steal()" alt="one">
    <img src="saver-asset://${B}" alt="missing">
    <img src="https://tracker.example/pixel.gif">
    <iframe src="https://evil.example"></iframe><style>body{display:none}</style>
    <svg><script>1</script></svg><form action="/x"><input name="p"></form>`;
  const doc = readerDocument(html, (id) => (id === A ? 'data:image/png;base64,AAAA' : null), style);
  const body = doc.slice(doc.indexOf('<body>'));

  it('removes scripts, handlers, frames, forms and styles from the article', () => {
    expect(body).not.toMatch(
      /<script|onclick|onerror|<iframe|<form|<input|<svg|display:none|javascript:/i,
    );
    expect(body).toContain('<h1>Title</h1>');
  });

  it('keeps cached images, drops the rest, and never substitutes another image', () => {
    expect(body).toContain('src="data:image/png;base64,AAAA"');
    expect(body).not.toContain('missing');
    expect(body).not.toContain('tracker.example');
    expect(articleImageIds(html)).toEqual([A, B]);
  });

  it('opens links outside the frame', () => {
    expect(body).toMatch(
      /<a href="https:\/\/example.com\/a" target="_blank" rel="noreferrer noopener">good<\/a>/,
    );
  });

  it('never adopts the article’s nodes into the app’s own document (review finding 10)', () => {
    const adopted: Node[] = [];
    const created: string[] = [];
    const adoptNode = document.adoptNode.bind(document);
    const createElement = document.createElement.bind(document);
    const spyAdopt = (n: Node) => (adopted.push(n), adoptNode(n));
    const spyCreate = (tag: string, o?: ElementCreationOptions) => (
      created.push(tag),
      createElement(tag, o)
    );
    Object.assign(document, { adoptNode: spyAdopt, createElement: spyCreate });
    try {
      const out = readerDocument(
        `<p>Hi <img src="saver-asset://${A}" alt="x"></p>`,
        () => 'data:image/png;base64,AAAA',
        style,
      );
      expect(out).toContain('src="data:image/png;base64,AAAA"');
    } finally {
      Object.assign(document, { adoptNode, createElement });
    }
    expect(adopted).toEqual([]);
    expect(created).not.toContain('div');
  });

  it('runs in a sandbox with no scripts and an opaque origin, under its own CSP', () => {
    expect(READER_SANDBOX).not.toMatch(/allow-scripts|allow-same-origin/);
    expect(READER_SANDBOX.split(' ').sort()).toEqual([
      'allow-popups',
      'allow-popups-to-escape-sandbox',
    ]);
    expect(doc).toContain(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"`);
  });
});

// vitest:reader_frame (WP-10.55): the article sits under its own header (escaped text), a title
// that repeats the header is not drawn twice, the reader function's recipe block is drawn as a
// recipe card, and the measure is about 66 characters in the chosen face.
describe('reader view', () => {
  const recipe = `<section><h2>Ingredients</h2><ul><li>2 eggs</li><li>Flour</li></ul>
    <h2>Steps</h2><ol><li>Mix.</li><li>Bake.</li></ol></section>
    <h1>Lemon cake</h1><p>A cake for <b>Sundays</b>.</p>`;

  it('puts the header over the article, as text', () => {
    const doc = readerDocument('<p>Body</p>', () => null, style, {
      kicker: 'The Magazine · Culture',
      title: 'A <b>bold</b> idea',
      meta: 'By Ada Lovelace · 9 min read',
    });
    const body = doc.slice(doc.indexOf('<body>'));
    expect(body).toContain('<p class="r-kicker">The Magazine · Culture</p>');
    expect(body).toContain('<h1 class="r-title">A &#60;b&#62;bold&#60;/b&#62; idea</h1>');
    expect(body).toContain('<p class="r-meta">By Ada Lovelace · 9 min read</p>');
    expect(body.indexOf('r-head')).toBeLessThan(body.indexOf('<p>Body</p>'));
    // No header parts, no header.
    expect(readerDocument('<p>Body</p>', () => null, style)).not.toContain('class="r-head"');
  });

  it('draws the recipe block as a recipe card, first', () => {
    const doc = readerDocument(recipe, () => null, style, { title: 'Lemon cake' });
    const body = doc.slice(doc.indexOf('<article>'));
    expect(body.startsWith('<article><section class="r-recipe"><h2>Ingredients</h2>')).toBe(true);
    expect(doc).toContain('.r-recipe ol > li::before');
    // A page whose first block is not the recipe block keeps it plain.
    const plain = readerDocument('<p>Intro</p>' + recipe, () => null, style);
    expect(plain).not.toContain('class="r-recipe"');
    expect(isRecipeBlock(null)).toBe(false);
  });

  it('drops a first heading that repeats the title', () => {
    const doc = readerDocument('<h1> Lemon  cake </h1><p>Text</p>', () => null, style, {
      title: 'Lemon cake',
    });
    expect(doc.slice(doc.indexOf('<article>'))).toBe(
      '<article><p>Text</p></article></main></body></html>',
    );
    const other = readerDocument('<h1>Another</h1>', () => null, style, { title: 'Lemon cake' });
    expect(other).toContain('<h1>Another</h1>');
  });

  it('sets a ~66ch measure in the chosen face, with images kept inside it', () => {
    const serif = readerDocument('<p>x</p>', () => null, { ...style, font: READER_FONTS.serif });
    expect(serif).toContain('max-width: 66ch');
    expect(serif).toContain(`font: 19px/1.7 ${READER_FONTS.serif}`);
    expect(serif).toMatch(/img \{ display: block; max-width: 100%; height: auto; max-height: 80vh/);
    const sans = readerDocument('<p>x</p>', () => null, { ...style, font: READER_FONTS.sans });
    expect(sans).toContain(`font: 19px/1.7 ${READER_FONTS.sans}`);
  });
});

// vitest:drop_classify (WP-10.61): each shape of Firefox's drag data becomes the save it asks for.
// Files are files; a tab from the tab strip (text/x-moz-text-internal) and an address from the
// browser's UI are bookmarks; an image dragged in a page (its element, the file promise, or HTML
// that holds only an <img>) is an image; a link in page content is a link; a YouTube or Vimeo
// address is the linked-video save; selected text is text.
import { describe, expect, it } from 'vitest';
import {
  MAX_URLS,
  PAGE_CONTENT_TYPE,
  carriesSomething,
  classifyDrop,
  htmlImage,
  looksLikeImage,
  snapshot,
  type DragSnapshot,
} from './classify';

const PAGE = 'https://shop.example/tables/walnut';

function drag(data: Record<string, string>, extra: Partial<DragSnapshot> = {}): DragSnapshot {
  return {
    types: Object.keys(data),
    data: data as DragSnapshot['data'],
    files: [],
    fromThisPage: false,
    baseUrl: PAGE,
    ...extra,
  };
}

describe('classifyDrop', () => {
  it('files from the desktop: one file entry each, in order', () => {
    const s = drag(
      {},
      {
        types: ['Files', 'application/x-moz-file'],
        files: [
          { name: 'photo.jpg', type: 'image/jpeg', size: 10 },
          { name: 'clip.mp4', type: 'video/mp4', size: 20 },
          { name: 'notes.pdf', type: 'application/pdf', size: 30 },
        ],
      },
    );
    expect(classifyDrop(s)).toEqual([
      { kind: 'file', index: 0, name: 'photo.jpg' },
      { kind: 'file', index: 1, name: 'clip.mp4' },
      { kind: 'file', index: 2, name: 'notes.pdf' },
    ]);
  });

  it('a tab from the tab strip is a bookmark, a YouTube tab the linked video', () => {
    expect(classifyDrop(drag({ 'text/x-moz-text-internal': PAGE }))).toEqual([
      { kind: 'page', url: PAGE, title: null },
    ]);
    const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    expect(classifyDrop(drag({ 'text/x-moz-text-internal': watch }))).toEqual([
      { kind: 'video_link', url: watch, title: null },
    ]);
  });

  it('a tab that is not a web page saves nothing', () => {
    expect(classifyDrop(drag({ 'text/x-moz-text-internal': 'about:preferences' }))).toEqual([]);
  });

  it('an image dragged in the page: its element gives the address and srcset', () => {
    const inspection = {
      srcsets: ['/a-400.jpg 400w, /a-1200.jpg 1200w'],
      baseUrl: PAGE,
      currentSrc: 'https://shop.example/a-400.jpg',
      src: 'https://shop.example/a.jpg',
    };
    const s = drag(
      {
        'text/x-moz-url': 'https://shop.example/a-400.jpg\na-400.jpg',
        'text/html': '<img src="https://shop.example/a-400.jpg">',
      },
      { fromThisPage: true, image: { url: inspection.currentSrc, inspection } },
    );
    expect(classifyDrop(s)).toEqual([
      { kind: 'image', url: 'https://shop.example/a-400.jpg', inspection },
    ]);
  });

  it("an image in a link: Firefox's file promise is the image, not the link", () => {
    const s = drag({
      'application/x-moz-file-promise-url': 'https://cdn.example/p/1.png',
      'text/x-moz-url': 'https://shop.example/item/1\nItem',
      'text/html':
        '<a href="https://shop.example/item/1"><img src="https://cdn.example/p/1.png"></a>',
      [PAGE_CONTENT_TYPE]: '<html><body>',
    });
    expect(classifyDrop(s)).toEqual([
      { kind: 'image', url: 'https://cdn.example/p/1.png', inspection: null },
    ]);
  });

  it('text/html that holds only an <img> is that image (a relative src resolves on the page)', () => {
    expect(
      classifyDrop(drag({ 'text/html': '<!--StartFragment--><img alt="x" src="/img/lamp.webp">' })),
    ).toEqual([{ kind: 'image', url: 'https://shop.example/img/lamp.webp', inspection: null }]);
    expect(htmlImage("<img src='data:image/png;base64,AAAA'>")).toBe('data:image/png;base64,AAAA');
    // Text around it: a selection, not an image.
    expect(htmlImage('<p>Walnut table <img src="/a.jpg"> on sale</p>', PAGE)).toBeNull();
    expect(htmlImage('<img src="/a.jpg"><img src="/b.jpg">', PAGE)).toBeNull();
  });

  it('an image address (by its path) is an image, wherever it came from', () => {
    const url = 'https://cdn.example/photos/table.JPG?w=800';
    expect(classifyDrop(drag({ 'text/uri-list': url, 'text/plain': url }))).toEqual([
      { kind: 'image', url, inspection: null },
    ]);
    expect(looksLikeImage('https://cdn.example/photos/table')).toBe(false);
  });

  it('a link in page content is a link, with its text as the title', () => {
    const s = drag({
      'text/x-moz-url': 'https://blog.example/post/42\nA good post',
      'text/html': '<a href="https://blog.example/post/42">A good post</a>',
      'text/plain': 'https://blog.example/post/42',
      [PAGE_CONTENT_TYPE]: '<html><body>',
    });
    expect(classifyDrop(s)).toEqual([
      { kind: 'link', url: 'https://blog.example/post/42', title: 'A good post' },
    ]);
    // The same link dragged inside the page the shelf runs on.
    const here = {
      ...s,
      types: s.types.filter((t) => t !== PAGE_CONTENT_TYPE),
      fromThisPage: true,
    };
    expect(classifyDrop(here)[0].kind).toBe('link');
  });

  it("the address bar's site icon or a bookmark (no page content) is a bookmark", () => {
    const s = drag({
      'text/x-moz-url': `${PAGE}\nWalnut table`,
      'text/uri-list': PAGE,
      'text/plain': PAGE,
    });
    expect(classifyDrop(s)).toEqual([{ kind: 'page', url: PAGE, title: 'Walnut table' }]);
  });

  it('a Vimeo link is the linked-video save', () => {
    const s = drag({
      'text/x-moz-url': 'https://vimeo.com/123456\nA film',
      [PAGE_CONTENT_TYPE]: '',
    });
    expect(classifyDrop(s)).toEqual([
      { kind: 'video_link', url: 'https://vimeo.com/123456', title: 'A film' },
    ]);
  });

  it('several addresses in text/uri-list: one save each, comments skipped, at most MAX_URLS', () => {
    const urls = Array.from({ length: MAX_URLS + 5 }, (_, i) => `https://a.example/${i}`);
    const s = drag({ 'text/uri-list': ['# a comment', ...urls].join('\r\n') });
    const entries = classifyDrop(s);
    expect(entries).toHaveLength(MAX_URLS);
    expect(entries[0]).toEqual({ kind: 'page', url: 'https://a.example/0', title: null });
  });

  it('selected text is a text item; text that is one address is that address', () => {
    expect(
      classifyDrop(
        drag({ 'text/plain': 'Walnut, 40 cm\nOil finish', 'text/html': '<p>Walnut, 40 cm</p>' }),
      ),
    ).toEqual([{ kind: 'text', text: 'Walnut, 40 cm\nOil finish' }]);
    expect(classifyDrop(drag({ 'text/plain': `  ${PAGE}  ` }))).toEqual([
      { kind: 'page', url: PAGE, title: null },
    ]);
  });

  it('nothing to save: empty text, a javascript: address', () => {
    expect(classifyDrop(drag({ 'text/plain': '   ' }))).toEqual([]);
    expect(classifyDrop(drag({ 'text/uri-list': 'javascript:alert(1)' }))).toEqual([]);
  });
});

describe('snapshot and carriesSomething', () => {
  it('reads only the known types, keeps the files, and survives a type it may not read', () => {
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });
    const dt = {
      types: ['text/plain', 'text/html', 'application/x-secret', 'Files'],
      files: [file],
      getData(type: string) {
        if (type === 'text/html') throw new Error('denied');
        return type === 'text/plain' ? 'hello' : '';
      },
    } as unknown as DataTransfer;
    const read = snapshot(dt, { fromThisPage: true });
    expect(read.snapshot.data).toEqual({ 'text/plain': 'hello' });
    expect(read.snapshot.files).toEqual([{ name: 'a.txt', type: 'text/plain', size: 1 }]);
    expect(read.files[0]).toBe(file);
    expect(classifyDrop(read.snapshot)).toEqual([{ kind: 'file', index: 0, name: 'a.txt' }]);
  });

  it('a drag with only private types (a sortable list of the page) carries nothing', () => {
    expect(carriesSomething(['application/x-sortable-id'])).toBe(false);
    expect(carriesSomething(['Files'])).toBe(true);
    expect(carriesSomething(['text/x-moz-text-internal'])).toBe(true);
  });
});

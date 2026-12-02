// @vitest-environment jsdom
// vitest:media_fallback (Direction A, approved 2026-11-14): the overlay's media pane never says "No
// image was saved". It shows the first it has of: (1) the picture, a page screenshot framed as a
// browser window with the site in its bar, labeled a screenshot, and "As you saw it when you saved
// it · {date}" under it; (2) for an article with its readable copy, the copy's opening on a paper
// sheet, which opens Read; (3) the page placard, the site's icon, site · domain, title,
// description and Open site on the site's color. Pictures and products without a picture get the
// placard too; a picture still arriving says so.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { MediaPane, openingParagraphs } from './MediaPane';

// The site's icon loads when it comes into view; here it never needs to.
beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

const ARTICLE = `<header><h1>Seen</h1></header><p>The first tram left at dawn.</p>
<figure><p>Caption, left out.</p></figure><p>It climbed to the castle.</p>`;

function asset(role: string, fields: Partial<Row> = {}): Row {
  return {
    id: `a-${role}`,
    item_id: 'i1',
    role,
    state: 'uploaded',
    deleted_at: null,
    sha256: `sha-${role}`,
    bucket: 'b',
    storage_path: `p/${role}`,
    mime: 'image/png',
    width: 1280,
    height: 2400,
    created_at: '2026-11-13T11:00:00Z',
    ...fields,
  } as Row;
}

function pane(fields: Partial<Row>, assets: Row[], reading?: Row) {
  const item = {
    id: 'i1',
    type: 'link',
    title: 'TechCrunch',
    source_url: 'https://techcrunch.com/2026/11/13/story',
    source_domain: 'techcrunch.com',
    source_site_name: 'TechCrunch',
    source_description: 'A news site reporting on technology.',
    created_at: '2026-11-13T11:00:00Z',
    deleted_at: null,
    ...fields,
  } as Row;
  const app = {
    cache: {
      url: vi.fn((a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`)),
      text: vi.fn(() => Promise.resolve(ARTICLE)),
      blob: vi.fn(() => Promise.reject(new Error('none'))),
    },
    library: {
      assets: new Map([[item.id, assets]]),
      products: new Map(),
      auctions: new Map(),
      index: {
        reading: new Map(reading ? [[item.id, reading]] : []),
        readable: new Set(reading ? [item.id] : []),
        transcripts: new Map(),
      },
      ai: { reader: false },
    },
    organize: {},
    notify: vi.fn(),
    prefs: { theme: 'light', preset: 'lighttable', accent: null },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <MediaPane item={item} />
    </AppContext.Provider>,
  );
  return app;
}

const frame = () => document.querySelector<HTMLElement>('[data-frame="browser"]');

describe('the media pane’s fallbacks', () => {
  it('1: frames a page screenshot as a browser window, labeled, with when it was taken', async () => {
    pane({}, [asset('screenshot'), asset('icon')]);
    await flush();
    const shot = frame()!;
    expect(shot).not.toBeNull();
    expect(within(shot).getByLabelText('Address of the saved page').textContent).toBe(
      'techcrunch.com',
    );
    expect(shot.textContent).toContain('Screenshot');
    expect(within(shot).getByRole('img', { name: 'Page screenshot' })).toBeTruthy();
    const caption = shot.querySelector('figcaption')!.textContent ?? '';
    expect(caption.startsWith(t('media.asSaved', { date: '' }))).toBe(true);
    expect(caption).toMatch(/2026/);
    expect(document.body.textContent).not.toContain('No image was saved');
  });

  it('1: frames a picture whose only image is a screenshot the same way', async () => {
    pane({ type: 'image', title: 'Shot' }, [asset('screenshot')]);
    await flush();
    expect(document.querySelector('[data-pane="image"]')!.getAttribute('data-fallback')).toBe(
      'screenshot',
    );
    expect(frame()).not.toBeNull();
  });

  it('1 before 2: a readable article with a screenshot shows the screenshot on Page', async () => {
    const html = asset('article_html', { id: 'h1', mime: 'text/html' });
    pane({ type: 'article' }, [html, asset('screenshot')], {
      id: 'i1',
      state: 'available',
      html_asset_id: 'h1',
      deleted_at: null,
    } as Row);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Page' }));
    });
    expect(frame()).not.toBeNull();
    expect(document.querySelector('[data-reader-opening]')).toBeNull();
  });

  it('2: shows the readable copy’s opening on paper when there is no picture, and opens Read', async () => {
    const html = asset('article_html', { id: 'h1', mime: 'text/html' });
    pane({ type: 'article', source_author: 'Sarah Perez' }, [html], {
      id: 'i1',
      state: 'available',
      html_asset_id: 'h1',
      deleted_at: null,
    } as Row);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Page' }));
    });
    await flush();
    expect(document.querySelector('[data-pane="link"]')!.getAttribute('data-fallback')).toBe(
      'reader',
    );
    const opening = screen.getByRole('button', { name: 'Open in Read' });
    // Its kicker (site · author) and title, from the reader's header.
    expect(opening.textContent).toContain('TechCrunch · By Sarah Perez');
    expect(opening.textContent).toContain('The first tram left at dawn.');
    expect(opening.textContent).toContain('It climbed to the castle.');
    expect(opening.textContent).not.toContain('Caption, left out.');
    await act(async () => {
      fireEvent.click(opening);
    });
    expect(document.querySelector('[data-pane="reading"]')!.getAttribute('data-reader-mode')).toBe(
      'read',
    );
  });

  it('3: shows a page without a picture as its placard, with Open site', () => {
    pane({}, [asset('icon')]);
    const pane3 = document.querySelector<HTMLElement>('[data-pane="link"]')!;
    expect(pane3.getAttribute('data-fallback')).toBe('placard');
    const card = pane3.querySelector<HTMLElement>('[data-panel="text"]')!;
    expect(within(card).getByRole('heading', { name: 'TechCrunch' })).toBeTruthy();
    expect(card.textContent).toContain('A news site reporting on technology.');
    expect(card.textContent).toContain('techcrunch.com');
    const open = within(card).getByRole('link', { name: 'Open site' });
    expect(open.getAttribute('href')).toBe('https://techcrunch.com/2026/11/13/story');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
  });

  it('3: gives a picture or a product with no picture the placard, never "No image was saved"', () => {
    for (const type of ['image', 'product']) {
      pane({ type, title: 'Lounge chair' }, []);
      const image = document.querySelector<HTMLElement>('[data-pane="image"]')!;
      expect(image.getAttribute('data-fallback')).toBe('placard');
      expect(within(image).getByRole('heading', { name: 'Lounge chair' })).toBeTruthy();
      expect(document.body.textContent).not.toContain('No image was saved');
      // No site icon: no letter in a white frame either (it read white on white in dark themes).
      expect(image.querySelector('.bg-white')).toBeNull();
      cleanup();
    }
  });

  it('says a picture is still arriving rather than showing the placard', () => {
    pane({ type: 'image' }, [asset('original', { state: 'pending_upload' })]);
    expect(document.body.textContent).toContain(t('media.arriving'));
    expect(document.querySelector('[data-fallback="placard"]')).toBeNull();
  });
});

describe('openingParagraphs', () => {
  it('takes the first paragraphs of the copy, outside figures, as plain text', () => {
    expect(openingParagraphs(ARTICLE)).toEqual([
      'The first tram left at dawn.',
      'It climbed to the castle.',
    ]);
    expect(openingParagraphs('<p>a</p><p>b</p><p>c</p><p>d</p><p>e</p>')).toHaveLength(4);
  });
});

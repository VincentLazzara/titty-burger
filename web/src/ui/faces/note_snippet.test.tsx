// @vitest-environment jsdom
// vitest:note_snippet (WP-10.22, R-20, F7, audit #9, LIB-15): an item with a note shows its first
// words in its face's slot, two lines at most (products and lots one): images in the glass strip
// (the note wins over the title), pages on a note line under the placard caption, products and
// lots under the price, files in the placard. The snippet is never set in the description's place
// or style; the card's height includes it; notes and ideas never repeat their own text.
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardHeight } from '@/ui/library/Card';
import { asset, draw, item, px, stubBrowser } from './card_test_kit';
import { faceLayout, SNIPPET } from './layout';
import { noteSnippet } from './text';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOTE = 'Wow very nice.';
const LONG_NOTE =
  'Wow very nice. Ask about the shipping to Lisbon before Friday, and whether the brass is solid or plated, because the last one tarnished.';

const snippetIn = (root: Element) => root.querySelector<HTMLElement>('[data-note-snippet]');

describe('note snippets', () => {
  it('puts an image’s note in its glass strip, in place of its title', () => {
    const photo = item({ type: 'image', title: 'Monstera by the window', body_md: NOTE });
    const { frame } = draw(photo, { assets: [asset('original')] });
    const strip = frame.querySelector('[data-caption="glass"]')!;
    const snip = snippetIn(strip)!;
    expect(snip.textContent).toBe(NOTE);
    expect(strip.textContent).not.toContain('Monstera');
    expect(snip.className).toMatch(/font-display/);
    expect(snip.className).toMatch(/italic/);
    expect(snip.querySelector('svg')).not.toBeNull();
  });

  it('holds two lines at most, counted before it renders', () => {
    const photo = item({ type: 'image', title: 'Lamp', body_md: LONG_NOTE });
    const layout = faceLayout(photo, [], 260);
    expect(layout.snippet!.lines).toBe(2);
    const { frame } = draw(photo);
    const snip = snippetIn(frame)!;
    expect(px(snip.style.height)).toBe(2 * SNIPPET.line);
    expect(snip.style.webkitLineClamp).toBe('2');
  });

  it('gives a page’s note a line of its own under the caption, never the description’s', () => {
    const page = item({
      type: 'bookmark',
      title: 'How to light a small room',
      source_url: 'https://bleep.is/rooms',
      source_description: 'Five ways to bring evening light into a small flat.',
      body_md: NOTE,
    });
    const { frame } = draw(page, {
      assets: [asset('preview', { width: 1200, height: 630 })],
      face: 'placard',
    });
    const caption = frame.querySelector('[data-caption="placard"]')!;
    const desc = caption.querySelector<HTMLElement>('[data-description]')!;
    const snip = snippetIn(caption)!;
    expect(desc.textContent).not.toContain(NOTE);
    expect(snip.textContent).toBe(NOTE);
    // After the description, in the note's own type, never the description's.
    expect(desc.compareDocumentPosition(snip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(snip.className).not.toBe(desc.className);
    expect(desc.className).not.toMatch(/italic/);
    expect(snip.className).toMatch(/italic/);
  });

  it('puts a product’s and a lot’s note on one line under the price', () => {
    for (const type of ['product', 'auction']) {
      const row = item({ id: type, type, title: 'Brass reading lamp', body_md: LONG_NOTE });
      const { frame } = draw(row);
      const caption = frame.querySelector('[data-catalog-caption]')!;
      const snip = snippetIn(frame)!;
      expect(caption.compareDocumentPosition(snip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(px(snip.style.height)).toBe(SNIPPET.line);
      expect(snip.style.webkitLineClamp).toBe('1');
      cleanup();
    }
  });

  it('puts a file’s note in its placard', () => {
    const file = item({ type: 'file', title: 'Lease.pdf', body_md: NOTE });
    const { frame } = draw(file);
    expect(snippetIn(frame.querySelector('[data-face-body="placard"]')!)!.textContent).toBe(NOTE);
  });

  it('makes room for it in the card’s height before anything loads', () => {
    for (const type of ['bookmark', 'product', 'auction', 'file']) {
      const bare = item({ type, title: 'Something', source_url: 'https://a.com/x' });
      const noted = { ...bare, body_md: NOTE };
      expect(cardHeight(noted, [], 260), type).toBeGreaterThan(cardHeight(bare, [], 260));
    }
    // On a picture the strip lies over it; on a plain caption it adds its lines.
    const photo = item({ type: 'image', title: 'Lamp' });
    expect(cardHeight({ ...photo, body_md: NOTE }, [], 260, { face: 'plain' })).toBeGreaterThan(
      cardHeight(photo, [], 260, { face: 'plain' }),
    );
  });

  it('never repeats a note’s or an idea’s own text', () => {
    const note = item({ type: 'note', title: 'List', body_md: 'Milk and eggs' });
    const idea = item({ id: 'idea', type: 'text', body_md: 'The details make the design.' });
    expect(noteSnippet(note)).toBeNull();
    expect(noteSnippet(idea)).toBeNull();
    expect(snippetIn(draw(note).frame)).toBeNull();
    cleanup();
    expect(snippetIn(draw(idea).frame)).toBeNull();
  });

  it('shows nothing for an empty note', () => {
    expect(noteSnippet(item({ type: 'image', body_md: '  \n ' }))).toBeNull();
  });
});

// AU-9, round 2 review (2026-11-29): an untitled note was "Note" to a screen reader, though its
// first line names it, as the notebook's tabs and the overlay do.
describe('an untitled note’s card', () => {
  it('is named by its first line, without its Markdown; by its title when it has one', () => {
    const groceries = item({ id: 'n1', type: 'note', body_md: '# Groceries\n\n- eggs\n- milk' });
    expect(draw(groceries).host.getAttribute('aria-label')).toBe('Groceries');
    cleanup();
    const titled = item({ id: 'n2', type: 'note', title: 'Shopping', body_md: '# Groceries' });
    expect(draw(titled).host.getAttribute('aria-label')).toBe('Shopping');
    cleanup();
    // Nothing to name it by: its kind.
    expect(
      draw(item({ id: 'n3', type: 'note', body_md: '' })).host.getAttribute('aria-label'),
    ).toBe('Note');
  });
});

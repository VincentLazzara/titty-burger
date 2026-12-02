// @vitest-environment jsdom
// vitest:placard_flip (WP-10.22, R-22, F10): the hover bar's ⓘ and I on the focused card flip a
// placard to its back; Esc, I again and leaving the card flip it back; a click still opens the
// item; reduced motion crossfades; the back says the note, the source and the saved date.
import { act, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draw, item, media, stubBrowser } from './card_test_kit';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

beforeEach(() => {
  stubBrowser();
  media();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = item({
  id: 'p1',
  type: 'bookmark',
  title: 'Carris timetables',
  source_url: 'https://www.carris.pt/horarios',
  source_domain: 'carris.pt',
  body_md: 'Line 28 runs every 12 minutes.',
});

const flipOf = (frame: HTMLElement) => frame.querySelector<HTMLElement>('.face-flip')!;
const flipped = (frame: HTMLElement) => flipOf(frame).hasAttribute('data-flipped');

describe('placard flip', () => {
  it('flips with the hover bar’s ⓘ and back again', () => {
    const { frame, host } = draw(page);
    const info = within(host).getByRole('button', { name: 'Show details' });
    expect(flipped(frame)).toBe(false);
    fireEvent.click(info);
    expect(flipped(frame)).toBe(true);
    expect(
      within(host).getByRole('button', { name: 'Show the front' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(within(host).getByRole('button', { name: 'Show the front' }));
    expect(flipped(frame)).toBe(false);
  });

  it('flips with I on the focused card; Esc and I again flip it back', () => {
    const { frame, host } = draw(page);
    host.focus();
    fireEvent.keyDown(host, { key: 'i' });
    expect(flipped(frame)).toBe(true);
    fireEvent.keyDown(host, { key: 'Escape' });
    expect(flipped(frame)).toBe(false);
    fireEvent.keyDown(host, { key: 'I' });
    expect(flipped(frame)).toBe(true);
    fireEvent.keyDown(host, { key: 'i' });
    expect(flipped(frame)).toBe(false);
    // A modified I is someone else's shortcut.
    fireEvent.keyDown(host, { key: 'i', metaKey: true });
    expect(flipped(frame)).toBe(false);
  });

  it('flips back when the pointer leaves the card', () => {
    const { frame, host } = draw(page);
    fireEvent.keyDown(host, { key: 'i' });
    expect(flipped(frame)).toBe(true);
    fireEvent.mouseLeave(host);
    expect(flipped(frame)).toBe(false);
  });

  it('still opens the item on a click and a double click', () => {
    const { host, handlers } = draw(page);
    fireEvent.keyDown(host, { key: 'i' });
    fireEvent.click(host);
    fireEvent.doubleClick(host);
    expect(handlers.onActivate).toHaveBeenCalledTimes(1);
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
  });

  it('turns 500 ms on its Y axis, and crossfades with reduced motion', async () => {
    const turn = draw(page);
    fireEvent.keyDown(turn.host, { key: 'i' });
    expect(flipOf(turn.frame).dataset.motion).toBe('turn');
    cleanup();
    media({ reduced: true });
    const fade = draw(page);
    await act(async () => {
      fireEvent.keyDown(fade.host, { key: 'i' });
    });
    expect(flipOf(fade.frame).dataset.motion).toBe('fade');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(import.meta.dirname, '../../styles/faces.css'), 'utf8');
    // 500 ms (R-22) on the tokens (R-55): two and a half times --dur.
    expect(css).toMatch(
      /\.face-flipper \{[^}]*transition: transform calc\(var\(--dur\) \* 2\.5\) var\(--ease-out\)/,
    );
    expect(css).toMatch(/\[data-motion='fade'\] \.face-side \{[^}]*opacity var\(--f-dur-fast\)/);
  });

  it('says the note, the source and the saved date on its back', () => {
    const { frame, host } = draw(page);
    fireEvent.keyDown(host, { key: 'i' });
    const back = frame.querySelector<HTMLElement>('[data-face-back]')!;
    expect(back.textContent).toContain('Your note');
    expect(back.textContent).toContain('Line 28 runs every 12 minutes.');
    expect(back.textContent).toContain('Source');
    expect(back.textContent).toContain('carris.pt');
    expect(back.textContent).toContain('Saved');
    expect(back.textContent).toMatch(/Nov 3, 2026/);
  });

  it('flips ideas and files too, and not a picture or a note', () => {
    for (const row of [
      item({ id: 'q', type: 'text', body_md: 'Less, but better.' }),
      item({ id: 'f', type: 'file', title: 'Lease.pdf' }),
    ]) {
      const { host } = draw(row);
      expect(within(host).queryByRole('button', { name: 'Show details' })).not.toBeNull();
      cleanup();
    }
    for (const row of [
      item({ id: 'i', type: 'image', title: 'Lamp' }),
      item({ id: 'n', type: 'note', body_md: 'Milk' }),
    ]) {
      const { host } = draw(row);
      expect(within(host).queryByRole('button', { name: 'Show details' })).toBeNull();
      cleanup();
    }
  });
});

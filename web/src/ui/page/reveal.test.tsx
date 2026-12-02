// @vitest-environment jsdom
// vitest:reveal (AU-7, round 2 AU-8): a page opened at a line of a search shows the line's tab and
// marks the line; a page opened at what a capture just saved to it (the toast's Open or Show, a
// paste or drop on the page) shows the tab its cards are on and marks the cards. On the user's
// Organization page the note saved there was on no tab shown (Overview): only Open could reach it.
//
// Round 2 review: the tab can be the page body ("Overview", id null): the cards are under the
// first tab when the Cards tab was removed, and a line can be in the body. null meant "no switch"
// as well, so the page stayed on the other tab. And the mark waits while the item is open over
// the page: it ran out under the overlay before anyone could see it.
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TabEntry, TabLayout } from '@/core/page/tabs';
import { requestReveal, revealFor, tabToShow, useRevealLine } from './reveal';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  location.hash = '';
});
beforeAll(() => {
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
});

const entry = (id: string | null, cards = false): TabEntry => ({ id, block: null, cards });

/** A page with tabs: Overview (the body), To Do, and Cards; or as `l` says. */
const layout = (l: Partial<TabLayout> = {}): TabLayout => ({
  tabbed: true,
  order: [entry(null), entry('todo'), entry('cards', true)],
  cardsTab: 'cards',
  cardsBlock: null,
  frozen: [],
  place: 'tab',
  ...l,
});

/** Overview, To Do and Plans; the cards under the first tab, the body (what removing Cards does). */
const underBody = layout({
  order: [entry(null), entry('todo'), entry('plans')],
  cardsTab: null,
  place: 'first',
});

function Page({
  activeTabId,
  setActiveTabId,
  tabs,
  notYet = false,
}: {
  activeTabId: string | null;
  setActiveTabId(id: string | null): void;
  tabs: TabLayout;
  /** The note's card is not drawn yet (the library has not heard of it). */
  notYet?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  useRevealLine('org', activeTabId, setActiveTabId, root, activeTabId, tabs);
  const cardsHere = tabs.place === 'first' ? activeTabId === null : activeTabId === tabs.cardsTab;
  return (
    <div ref={root}>
      {cardsHere && (
        <>
          {!notYet && <div data-item="note-1">note</div>}
          <div data-item="link-a">a</div>
          <div data-item="link-b">b</div>
        </>
      )}
      {activeTabId === null && <p data-block="body-line">Measure the counter</p>}
      <p data-block="line-1">Pantry Closet</p>
    </div>
  );
}

const marked = (c: HTMLElement, sel: string) =>
  c.querySelector(sel)!.hasAttribute('data-search-hit');

describe('a page opened at what was asked', () => {
  it('shows the tab the cards are on, then scrolls to the card and marks it', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const setTab = vi.fn();
    requestReveal({ collectionId: 'org', itemIds: ['note-1'] });
    const { rerender, container } = render(
      <Page activeTabId={null} setActiveTabId={setTab} tabs={layout()} />,
    );
    expect(setTab).toHaveBeenCalledWith('cards');
    rerender(<Page activeTabId="cards" setActiveTabId={setTab} tabs={layout()} />);
    expect(scroll).toHaveBeenCalled();
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    expect(revealFor('org')).toBeNull();
  });

  // The capture toast's Open on the page already shown: nothing on the page changes, and the
  // request waited unseen until it ran out (prod copy, Organization: still Overview, no card).
  it('answers a request made while the page is already shown', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const setTab = vi.fn();
    const { rerender, container } = render(
      <Page activeTabId={null} setActiveTabId={setTab} tabs={layout()} />,
    );
    expect(setTab).not.toHaveBeenCalled();
    act(() => requestReveal({ collectionId: 'org', itemIds: ['note-1'] }));
    expect(setTab).toHaveBeenCalledWith('cards');
    rerender(<Page activeTabId="cards" setActiveTabId={setTab} tabs={layout()} />);
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
  });

  // Show, after two links saved: it asked for no card, and the page stayed on a tab without them.
  it('shows several cards: their tab, the first in view, each marked', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const setTab = vi.fn();
    requestReveal({ collectionId: 'org', itemIds: ['link-a', 'link-b'] });
    const { rerender, container } = render(
      <Page activeTabId="todo" setActiveTabId={setTab} tabs={layout()} />,
    );
    expect(setTab).toHaveBeenCalledWith('cards');
    rerender(<Page activeTabId="cards" setActiveTabId={setTab} tabs={layout()} />);
    expect(scroll.mock.contexts[0]).toBe(container.querySelector('[data-item="link-a"]'));
    expect(marked(container, '[data-item="link-a"]')).toBe(true);
    expect(marked(container, '[data-item="link-b"]')).toBe(true);
    expect(marked(container, '[data-item="note-1"]')).toBe(false);
  });

  it('shows the body when the cards are under it, from another tab', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const setTab = vi.fn();
    requestReveal({ collectionId: 'org', itemIds: ['note-1'] });
    const { rerender, container } = render(
      <Page activeTabId="plans" setActiveTabId={setTab} tabs={underBody} />,
    );
    expect(setTab).toHaveBeenCalledWith(null);
    rerender(<Page activeTabId={null} setActiveTabId={setTab} tabs={underBody} />);
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
  });

  it('still shows a line on its own tab, and one in the body from another tab', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const setTab = vi.fn();
    requestReveal({ collectionId: 'org', blockId: 'line-1', tabId: 'todo' });
    const { rerender, container } = render(
      <Page activeTabId={null} setActiveTabId={setTab} tabs={layout()} />,
    );
    expect(setTab).toHaveBeenLastCalledWith('todo');
    rerender(<Page activeTabId="todo" setActiveTabId={setTab} tabs={layout()} />);
    expect(marked(container, '[data-block="line-1"]')).toBe(true);

    act(() => requestReveal({ collectionId: 'org', blockId: 'body-line', tabId: null }));
    expect(setTab).toHaveBeenLastCalledWith(null);
    rerender(<Page activeTabId={null} setActiveTabId={setTab} tabs={layout()} />);
    expect(marked(container, '[data-block="body-line"]')).toBe(true);
  });

  // The toast's Open puts the note over the page: the mark ran out under it after 2.4 s, so
  // whoever read the note for longer found no mark when they closed it.
  it('keeps the mark while the item is open over the page, and a moment after it closes', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    Element.prototype.scrollIntoView = vi.fn();
    location.hash = '#/c/org?item=note-1';
    requestReveal({ collectionId: 'org', itemIds: ['note-1'] });
    const { container } = render(
      <Page activeTabId="cards" setActiveTabId={vi.fn()} tabs={layout()} />,
    );
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    act(() => {
      location.hash = '#/c/org';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    act(() => void vi.advanceTimersByTime(3000));
    expect(marked(container, '[data-item="note-1"]')).toBe(false);
  });

  // Open asks for the card and sets the address in one go; the page can find the card before the
  // route hears of the item (the hashchange comes later), and the mark ran out under the overlay.
  it('keeps the mark when the card is found before the route hears the item opened', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    Element.prototype.scrollIntoView = vi.fn();
    location.hash = '#/c/org';
    const { container } = render(
      <Page activeTabId="cards" setActiveTabId={vi.fn()} tabs={layout()} />,
    );
    act(() => {
      requestReveal({ collectionId: 'org', itemIds: ['note-1'] });
      history.replaceState(null, '', '#/c/org?item=note-1');
    });
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    act(() => void window.dispatchEvent(new HashChangeEvent('hashchange')));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
    act(() => {
      history.replaceState(null, '', '#/c/org');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    act(() => void vi.advanceTimersByTime(3000));
    expect(marked(container, '[data-item="note-1"]')).toBe(false);
  });

  // A paste on a loaded machine (review, e2e): the card came after 120 frames, and the page had
  // stopped looking; nothing else about the page changes when a card arrives.
  it('looks for a card as long as the request waits, not for a number of frames', () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'Date',
      ],
    });
    Element.prototype.scrollIntoView = vi.fn();
    location.hash = '#/c/org';
    requestReveal({ collectionId: 'org', itemIds: ['note-1'] });
    // Nothing the page hook watches changes: the same tab, the same handlers, the same tabs.
    const setTab = vi.fn();
    const tabs = layout();
    const { rerender, container } = render(
      <Page activeTabId="cards" setActiveTabId={setTab} tabs={tabs} notYet />,
    );
    act(() => void vi.advanceTimersByTime(3000));
    rerender(<Page activeTabId="cards" setActiveTabId={setTab} tabs={tabs} />);
    act(() => void vi.advanceTimersByTime(100));
    expect(marked(container, '[data-item="note-1"]')).toBe(true);
  });

  it('with nothing over the page, the mark goes after a moment', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    Element.prototype.scrollIntoView = vi.fn();
    location.hash = '#/c/org';
    requestReveal({ collectionId: 'org', blockId: 'line-1', tabId: null });
    const { container } = render(
      <Page activeTabId={null} setActiveTabId={vi.fn()} tabs={layout()} />,
    );
    expect(marked(container, '[data-block="line-1"]')).toBe(true);
    act(() => void vi.advanceTimersByTime(3000));
    expect(marked(container, '[data-block="line-1"]')).toBe(false);
  });
});

describe('the tab a request needs', () => {
  const card = { collectionId: 'org', itemIds: ['x'] };
  const line = (tabId: string | null) => ({ collectionId: 'org', blockId: 'b', tabId });
  it('is none when the tab shown will do', () => {
    expect(tabToShow(card, layout(), 'cards')).toBeUndefined();
    expect(tabToShow(card, layout({ place: 'every' }), 'todo')).toBeUndefined();
    expect(tabToShow(card, layout({ tabbed: false }), null)).toBeUndefined();
    expect(tabToShow(card, null, null)).toBeUndefined();
    expect(tabToShow(card, underBody, null)).toBeUndefined();
    expect(tabToShow(line('todo'), layout(), 'todo')).toBeUndefined();
    expect(tabToShow(line(null), layout(), null)).toBeUndefined();
  });

  it('is the cards’ tab, the first tab (the body too) or the line’s', () => {
    expect(tabToShow(card, layout(), null)).toBe('cards');
    expect(tabToShow(card, underBody, 'todo')).toBeNull();
    expect(
      tabToShow(card, layout({ place: 'first', order: [entry('notes'), entry('todo')] }), 'todo'),
    ).toBe('notes');
    expect(tabToShow(line('todo'), layout(), 'cards')).toBe('todo');
    expect(tabToShow(line(null), layout(), 'todo')).toBeNull();
  });

  it('is none for a tab the bar does not have', () => {
    expect(tabToShow(line('gone'), layout(), 'todo')).toBeUndefined();
    const noBody = layout({ order: [entry('todo'), entry('cards', true)] });
    expect(tabToShow(line(null), noBody, 'todo')).toBeUndefined();
  });
});

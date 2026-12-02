// @vitest-environment jsdom
// vitest:slash_menu (WP-10.15, ADR-0013 §3 '"/" opens the insert menu'; a1-catalog, round 3): the
// slash menu offers the one block catalog, Basic first, then the text colors; typing filters it;
// it is driven by the keyboard and the mouse. Its rows come from BlockOptions: an icon and one word
// on one line, group headings as role=group, a tip on hover (400 ms) that is also the row's
// description, a muted Markdown key, and "No match".
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TipProvider } from '@/ui/kit/popover';
import { CARDS } from '../add/blockItems';
import { filterSlash, SlashMenu, slashItems, type SlashItem } from './SlashMenu';

beforeEach(() => {
  // Radix sizes a tip's arrow with a ResizeObserver, which jsdom lacks.
  vi.stubGlobal(
    'ResizeObserver',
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
  vi.useRealTimers();
});

const SUBS = [{ id: 'c2', name: 'Cafés' }];
const ANCHOR = { left: 10, top: 10, bottom: 30 };
const draw = (ui: ReactNode) => render(<TipProvider>{ui}</TipProvider>);
const menu = (items: readonly SlashItem[], query = '', active = 0) => (
  <SlashMenu
    items={items}
    query={query}
    active={active}
    anchor={ANCHOR}
    onActive={() => {}}
    onPick={() => {}}
  />
);
const row = (label: string) =>
  screen
    .getAllByRole('option')
    .find((o) => o.querySelector('.page-slash-label')?.textContent === label)!;

describe('slash items', () => {
  it('has Basic, text, lists, rows, dividers, more and colors, in that order', () => {
    const items = slashItems(SUBS);
    const groups = [...new Set(items.map((i) => i.group))];
    expect(groups).toEqual(['basic', 'text', 'lists', 'rows', 'dividers', 'more', 'color']);
    expect(items.filter((i) => i.group === 'basic').map((i) => i.label)).toEqual([
      'Text',
      'Heading',
      'Notebook',
      'Row',
      'Links',
      'Divider',
      'Whiteboard',
    ]);
    expect(items.filter((i) => i.group === 'rows')).toHaveLength(7);
    expect(items.find((i) => i.id === 'text-heading')?.action).toEqual({
      type: 'style',
      style: 'heading',
    });
    expect(items.find((i) => i.id === 'row-film')?.action).toEqual({
      type: 'insert',
      preset: 'row-film',
    });
    const link = items.find((i) => i.id === 'link');
    expect(link?.action).toEqual({ type: 'open' });
    expect(link?.children?.[0].action).toEqual({
      type: 'insert',
      preset: 'link',
      props: { collection: 'c2' },
    });
  });

  it('filters by name first, then by keyword, and finds nothing for nonsense', () => {
    const items = slashItems(SUBS);
    const ids = (q: string) => filterSlash(items, q).map((i) => i.id);
    expect(ids('head')[0]).toBe('text-heading');
    expect(ids('film')[0]).toBe('row-film');
    expect(ids('todo')).toContain('text-todo');
    expect(ids('check')).toContain('text-todo');
    expect(ids('h1')[0]).toBe('text-title');
    // A name is found straight away; its card too once the editor adds cards (CARDS).
    expect(ids('caf')).toEqual(['link-c2', ...(CARDS ? ['card-c2'] : [])]);
    expect(ids('red')).toContain('color-red');
    expect(ids('zzzz')).toEqual([]);
    expect(ids('')).toHaveLength(items.length);
  });
});

describe('slash menu', () => {
  it('shows the groups, marks the active row and picks with the mouse', () => {
    const items = filterSlash(slashItems(SUBS), '');
    const onPick = vi.fn();
    const onActive = vi.fn();
    draw(
      <SlashMenu
        items={items}
        query=""
        active={2}
        anchor={ANCHOR}
        onActive={onActive}
        onPick={onPick}
      />,
    );
    const list = screen.getByRole('listbox', { name: 'Blocks' });
    for (const name of ['Basic', 'Text', 'Lists', 'Rows', 'Dividers', 'More', 'Color'])
      expect(within(list).getByRole('group', { name })).toBeTruthy();
    const basic = within(list).getByRole('group', { name: 'Basic' });
    expect(within(basic).getAllByRole('option')).toHaveLength(7);
    const options = screen.getAllByRole('option');
    expect(options[2].getAttribute('aria-selected')).toBe('true');
    expect(options[2].textContent).toBe('Notebook');
    expect(options[2].getAttribute('data-insert')).toBe('notebook');
    fireEvent.pointerMove(options[4]);
    expect(onActive).toHaveBeenCalledWith(4);
    fireEvent.mouseDown(options[4]);
    fireEvent.click(options[4]);
    expect(onPick).toHaveBeenCalledWith(items[4]);
  });

  it('draws each row on one line: a word, a muted key, and "›" for names', () => {
    draw(menu(filterSlash(slashItems(SUBS), '')));
    // No second line under a name: what it is goes in its tip.
    expect(row('Row').textContent).toBe('Row');
    expect(row('Gallery').textContent).toBe('Gallery');
    expect(row('Heading').querySelector('kbd')?.textContent).toBe('###');
    expect(row('Subcollection').querySelector('.page-slash-more')).not.toBeNull();
    expect(row('Gallery').querySelector('.page-slash-more')).toBeNull();
    expect(row('Notebook').getAttribute('aria-description')).toBe('Pages of notes');
    expect(row('Heading').hasAttribute('aria-description')).toBe(false);
  });

  it('shows a row’s tip after 400 ms of hover', async () => {
    vi.useFakeTimers();
    draw(menu(filterSlash(slashItems(SUBS), '')));
    await act(async () => {
      fireEvent.pointerMove(row('Notebook'), { pointerType: 'mouse' });
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByRole('tooltip').textContent).toBe('Pages of notes');
  });

  it('filtered, is one list where each row says its group in a muted tag', () => {
    draw(menu(filterSlash(slashItems(SUBS), 'ga'), 'ga'));
    expect(screen.queryAllByRole('group')).toHaveLength(0);
    const gallery = screen.getAllByRole('option')[0];
    expect(gallery.querySelector('.page-slash-label')?.textContent).toBe('Gallery');
    expect(gallery.querySelector('.page-slash-tag')?.textContent).toBe('Rows');
  });

  it('lists a row’s names once its word is typed, each tagged with it', () => {
    const items = slashItems(SUBS);
    draw(menu(filterSlash(items, 'Subcollection '), 'Subcollection '));
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['CafésSubcollection']);
    expect(options[0].getAttribute('data-insert')).toBe('link');
  });

  it('says so when nothing matches', () => {
    draw(menu([], 'zzzz'));
    expect(screen.getByText('No match')).toBeTruthy();
  });

  it('draws the notebook’s own items the same way: a style’s Markdown key, else a tip', () => {
    const items: SlashItem[] = [
      {
        id: 'style-quote',
        group: 'decorations',
        label: 'Quote',
        hint: '>',
        keywords: [],
        icon: null,
        action: { type: 'style', style: 'quote' },
      },
      {
        id: 'insert-code',
        group: 'more',
        label: 'Code',
        hint: 'Type ``` to start one',
        keywords: [],
        icon: null,
        action: { type: 'insert', preset: 'code' },
      },
    ];
    draw(menu(items));
    expect(row('Quote').textContent).toBe('Quote>');
    expect(row('Code').textContent).toBe('Code');
    expect(row('Code').getAttribute('aria-description')).toBe('Type ``` to start one');
  });

  it('takes the colors of the page it opens on, not the app theme', () => {
    const doc = document.createElement('article');
    doc.className = 'page-doc';
    doc.setAttribute('data-colors', 'light');
    doc.setAttribute('data-text', '');
    doc.style.setProperty('--page-doc', '#f4efe6');
    doc.style.setProperty('--page-text', '#2b2118');
    const editor = document.createElement('div');
    editor.tabIndex = 0;
    doc.append(editor);
    document.body.append(doc);
    editor.focus();
    draw(menu(filterSlash(slashItems(SUBS), '')));
    const el = document.querySelector<HTMLElement>('.page-slash')!;
    expect(el.getAttribute('data-colors')).toBe('light');
    expect(el.hasAttribute('data-text')).toBe(true);
    expect(el.style.getPropertyValue('--page-doc')).toBe('#f4efe6');
    expect(el.style.getPropertyValue('--page-text')).toBe('#2b2118');
    doc.remove();
  });

  it('opens on whole pixels beside a caret that is not', () => {
    draw(
      <SlashMenu
        items={filterSlash(slashItems(SUBS), '')}
        query=""
        active={0}
        anchor={{ left: 120.37, top: 40.2, bottom: 61.55 }}
        onActive={() => {}}
        onPick={() => {}}
      />,
    );
    const el = document.querySelector<HTMLElement>('.page-slash')!;
    expect(el.style.left).toMatch(/^\d+px$/);
    expect(el.style.top).toMatch(/^\d+px$/);
  });
});

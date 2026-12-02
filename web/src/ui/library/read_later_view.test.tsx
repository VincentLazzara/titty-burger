// @vitest-environment jsdom
// vitest:read_later_view (the design review, SR 01, 10): Read later's header has "Unread · Read",
// with counts, so an article marked read is one click away; the Read side has its own address.
// The page says what it is once: the note under the title while it lists something, the empty
// state's words when it does not.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LibraryIndex } from '@/core/scope';
import { fakeApp, Shell } from '@/ui/home/test_shell';
import { parseRoute } from '@/ui/route';
import { ScopeHeader } from './ScopeHeader';

afterEach(() => {
  cleanup();
  location.hash = '';
});

const article = (id: string, read: boolean): Row =>
  ({
    id,
    type: 'article',
    title: id,
    created_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    read_at: read ? '2026-11-12T00:00:00Z' : null,
  }) as Row;

const index = new LibraryIndex({
  items: [article('a', false), article('b', false), article('c', true)],
  collections: [],
  item_collections: [],
  item_tags: [],
  reading_content: [],
});

function header(hash: string, count: number) {
  render(
    <Shell app={fakeApp(index)}>
      <ScopeHeader route={parseRoute(hash)} count={count} savedName={null} />
    </Shell>,
  );
}

describe('Read later’s header', () => {
  it('switches between Unread and Read, with their counts', async () => {
    header('#/later', 2);
    const unread = screen.getByRole('radio', { name: /Unread/ });
    const read = screen.getByRole('radio', { name: /^Read/ });
    expect(unread.getAttribute('aria-checked')).toBe('true');
    expect(unread.textContent).toContain('2');
    expect(read.textContent).toContain('1');
    await act(async () => {
      fireEvent.click(read);
    });
    expect(location.hash).toBe('#/later/read');
  });

  it('says what the page is once: under the title while it lists something', () => {
    header('#/later', 2);
    expect(document.querySelector('[data-later-note]')?.textContent).toContain(
      'have not marked read',
    );
    cleanup();
    header('#/later', 0);
    expect(document.querySelector('[data-later-note]')).toBeNull();
    cleanup();
    header('#/later/read', 1);
    expect(document.querySelector('[data-later-note]')?.textContent).toContain('marked read');
    expect(screen.getByRole('radio', { name: /^Read/ }).getAttribute('aria-checked')).toBe('true');
  });
});

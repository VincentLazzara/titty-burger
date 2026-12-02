// @vitest-environment jsdom
// vitest:page_text (WP-10.15): the empty tab's "Start writing" line starts a text block with the
// key typed on it, and that key does not also reach the library's single-key shortcuts.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageContext, type PageContextValue } from '../context';
import { EmptyLine } from './EmptyLine';
import { clearFocusRequests, onFocusRequest } from './focus';

afterEach(() => {
  cleanup();
  clearFocusRequests();
});

describe('the empty line', () => {
  it('starts a text block with the key typed, and keeps the key from window shortcuts', async () => {
    const insert = vi.fn(() => Promise.resolve('t9'));
    const value = {
      activeTabId: 'tab1',
      blocks: [],
      insert,
      clearFresh: vi.fn(),
    } as unknown as PageContextValue;
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    const took = vi.fn();
    onFocusRequest('t9', took);
    render(
      <PageContext.Provider value={value}>
        <EmptyLine />
      </PageContext.Provider>,
    );
    fireEvent.keyDown(screen.getByRole('button'), { key: 'e' });
    window.removeEventListener('keydown', onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledWith('text-body', { parent: 'tab1', index: 0 });
    await waitFor(() => expect(took).toHaveBeenCalledWith({ at: 'end', type: 'e' }));
  });
});

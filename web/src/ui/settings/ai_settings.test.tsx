// @vitest-environment jsdom
// vitest:ai_settings (the design review, SR 33): AI and automation in two sections, "AI" (the
// switches that use the assistant budget) and "Automatic" (Cards by kind and Reader view, not AI),
// each under the one heading style Settings uses for every section; each switch says what it does
// in one line with More for the rest; the label turns the switch, and a switch is at least 24 px
// to hit.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_ON } from '@/core/ai_features';
import { AppContext, type AppState } from '@/ui/app/context';
import { AI_ASSISTANT, AI_AUTOMATIC, AI_SWITCHES, AiSettings } from './AiSettings';

afterEach(cleanup);

function renderSettings() {
  const write = vi.fn(() => Promise.resolve());
  const state = { account: { write, userId: 'u' }, library: { ai: ALL_ON }, notify: vi.fn() };
  render(
    <AppContext.Provider value={state as unknown as AppState}>
      <AiSettings />
    </AppContext.Provider>,
  );
  return { write };
}

describe('AI and automation in Settings', () => {
  it('splits the switches into AI (with the budget said) and Automatic', () => {
    renderSettings();
    expect(AI_SWITCHES).toEqual([...AI_ASSISTANT, ...AI_AUTOMATIC]);
    expect(AI_AUTOMATIC).toEqual(['kind', 'reader']);
    const ai = screen.getByRole('region', { name: /^AI/ });
    const auto = screen.getByRole('region', { name: 'Automatic' });
    expect(within(ai).getByRole('heading', { level: 3 }).textContent).toBe(
      'AIUses the assistant budget',
    );
    for (const name of ['Names and summaries', 'Smart spaces from a sentence'])
      expect(within(ai).getByRole('switch', { name })).toBeTruthy();
    for (const name of ['Cards by kind', 'Reader view']) {
      expect(within(auto).getByRole('switch', { name })).toBeTruthy();
      expect(within(ai).queryByRole('switch', { name })).toBeNull();
    }
  });

  it('says each one in one line, with More for the rest', async () => {
    renderSettings();
    const row = document.querySelector('[data-ai-row="kind"]') as HTMLElement;
    const text = row.querySelector('[data-more-text]')!;
    expect(text.textContent).toBe('Reading cards, book covers, film posters, recipes.');
    expect(text.className).toContain('truncate');
    const more = within(row).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      fireEvent.click(more);
    });
    expect(text.textContent).toContain('Off shows every page as a website card');
    expect(within(row).getByRole('button', { name: 'Less' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('turns a switch from its label, and gives the switch a taller hit area', async () => {
    const { write } = renderSettings();
    const label = screen.getByText('Tags on notes');
    await act(async () => {
      fireEvent.click(label);
    });
    expect(write).toHaveBeenCalledWith('user_settings', 'u', {
      ai_features: { note_tags: false },
    });
    // 20 px to see; the ::before reaches 4 px past each edge (28 px to hit).
    const toggle = screen.getByRole('switch', { name: 'Reader view' });
    expect(toggle.className).toContain('h-5');
    expect(toggle.className).toContain('before:-inset-y-1');
  });
});

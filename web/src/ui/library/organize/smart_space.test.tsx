// @vitest-environment jsdom
// vitest:smart_space (WP-10.55; the user, 2026-11-13: "smart spaces (rule-based auto-sorting
// collections, sentence to rule via the model)", "add settings panel in app to turn any of these
// off at any time"). The rule editor builds a rule by hand from condition chips (field, values,
// "is" or "is not", all or any) and previews what it matches; Save writes it, and only then. A
// sentence fills the chips from assistant-rule's reply, with its summary and what it could not use;
// nothing is written until Save. With the smart_spaces switch off the sentence is gone and rules
// are still edited by hand. Remove rule makes the collection ordinary again, with Undo. A smart
// space's Home card and sidebar entry say it is smart.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { ALL_ON } from '@/core/ai_features';
import type { AskDeps } from '@/core/smart_ask';
import { LibraryIndex } from '@/core/scope';
import type { SmartRule } from '@/core/smart_rule';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { AI_SWITCHES, AiSettings } from '@/ui/settings/AiSettings';
import { CollectionCard } from '@/ui/home/CollectionStrip';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { PageContext, type PageContextValue } from '@/ui/page/context';
import { AutoMark, useRuleOnly } from './SmartMark';
import { SmartMeta } from '@/ui/page/PageHeader';
import { SmartRuleDialog } from './SmartRuleDialog';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
const NO_STYLES = new Map();
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => NO_STYLES }));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.now();
const ids = { reading: uuid7(), kitchen: uuid7() };
const items = [
  { id: uuid7(), type: 'article', title: 'Light', created_at: new Date(NOW).toISOString() },
  { id: uuid7(), type: 'article', title: 'Rooms', created_at: new Date(NOW).toISOString() },
  { id: uuid7(), type: 'image', title: 'Lamp', created_at: new Date(NOW).toISOString() },
].map((i) => ({ ...i, deleted_at: null })) as Row[];

function library(rule: SmartRule | null = null) {
  return new LibraryIndex(
    {
      items,
      collections: [
        {
          id: ids.reading,
          name: 'Reading',
          parent_id: null,
          sort_key: 'a',
          deleted_at: null,
          rule,
        },
        { id: ids.kitchen, name: 'Kitchen', parent_id: null, sort_key: 'b', deleted_at: null },
      ] as Row[],
      item_collections: [],
      item_tags: [],
      reading_content: [],
    },
    NOW,
  );
}

function app(index: LibraryIndex, ai = ALL_ON) {
  const organize = {
    setCollectionRule: vi.fn<(id: string, rule: SmartRule | null) => Promise<void>>(() =>
      Promise.resolve(),
    ),
  };
  const notify = vi.fn();
  const state = {
    organize,
    notify,
    account: { write: vi.fn(() => Promise.resolve()) },
    prefs: { collections: {} },
    library: { index, ai, assets: new Map() },
  };
  return { state, organize, notify };
}

const wrap = (state: unknown, node: ReactNode) => (
  <AppContext.Provider value={state as AppState}>
    <TipProvider delayDuration={0}>{node}</TipProvider>
  </AppContext.Provider>
);

function open(index: LibraryIndex, state: unknown, asker?: () => AskDeps) {
  const collection = index.collectionById.get(ids.reading)!;
  render(
    wrap(
      state,
      <SmartRuleDialog open onOpenChange={() => {}} collection={collection} asker={asker} />,
    ),
  );
  return screen.getByRole('dialog');
}

const click = async (el: Element) => {
  await act(async () => {
    fireEvent.click(el);
  });
};

const preview = () => document.querySelector('[data-smart-preview]')!.textContent ?? '';
const save = () => screen.getByRole('button', { name: /^Save rule/ });

describe('Make smart by hand', () => {
  it('builds the rule from chips, previews it, and writes it only on Save', async () => {
    const index = library();
    const { state, organize, notify } = app(index);
    const dialog = open(index, state);
    expect(within(dialog).getByText('Make “Reading” smart')).toBeTruthy();
    expect(document.querySelector('[data-smart-empty]')).not.toBeNull();
    expect((save() as HTMLButtonElement).disabled).toBe(true);

    await click(document.querySelector('[data-smart-add="kind"]')!);
    expect(preview()).toContain(t('smart.incomplete'));
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    const kind = document.querySelector('[data-smart-condition="kind"]')!;
    await click(within(kind as HTMLElement).getByRole('button', { name: 'Article' }));
    expect(preview()).toContain('2 items match now');
    // The count rides on Save, beside a picture of each match (here, their first letters on paper).
    expect(save().textContent).toBe('Save rule · 2 items');
    expect(document.querySelectorAll('[data-smart-preview] .smart-thumb')).toHaveLength(2);

    await click(within(kind as HTMLElement).getByRole('radio', { name: 'Is not' }));
    expect(preview()).toContain('1 item matches now');

    await click(document.querySelector('[data-smart-add="read"]')!);
    await click(screen.getByRole('radio', { name: 'Any condition' }));
    expect(organize.setCollectionRule).not.toHaveBeenCalled();

    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'any',
      when: [
        { field: 'kind', in: ['article'], not: true },
        { field: 'read', is: false },
      ],
    });
    expect(notify).toHaveBeenCalledWith('Reading is now a smart space');
  });

  it('adds tags and sites as a rule stores them, says when one cannot be, and removes a condition', async () => {
    const index = library();
    const { state, organize } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="tag"]')!);
    const tagField = screen.getByRole('combobox', { name: 'Add a tag' });
    fireEvent.change(tagField, { target: { value: '  Mid   Century ' } });
    fireEvent.keyDown(tagField, { key: 'Enter' });
    expect(document.querySelector('[data-smart-value="mid century"]')).not.toBeNull();

    await click(document.querySelector('[data-smart-add="site"]')!);
    const siteField = screen.getByRole('combobox', { name: 'Add a site, like example.com' });
    fireEvent.change(siteField, { target: { value: 'localhost' } });
    fireEvent.keyDown(siteField, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('Type a site like example.com.');
    fireEvent.change(siteField, { target: { value: 'https://www.Cooking.NYTimes.com/recipes' } });
    fireEvent.keyDown(siteField, { key: 'Enter' });
    expect(document.querySelector('[data-smart-value="cooking.nytimes.com"]')).not.toBeNull();

    await click(screen.getByRole('button', { name: 'Remove the Tag condition' }));
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'all',
      when: [{ field: 'site', in: ['cooking.nytimes.com'] }],
    });
  });

  it('keeps half-typed text with its own condition when an earlier one is removed', async () => {
    const index = library();
    const { state } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="tag"]')!);
    await click(document.querySelector('[data-smart-add="site"]')!);
    fireEvent.change(screen.getByRole('combobox', { name: 'Add a site, like example.com' }), {
      target: { value: 'nytim' },
    });
    await click(screen.getByRole('button', { name: 'Remove the Tag condition' }));
    const site = screen.getByRole('combobox', {
      name: 'Add a site, like example.com',
    }) as HTMLInputElement;
    expect(site.value).toBe('nytim');
    expect(screen.queryByRole('combobox', { name: 'Add a tag' })).toBeNull();
  });

  it('lets the days field be emptied and retyped, and puts it in range on leaving', async () => {
    const index = library();
    const { state, organize } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="saved"]')!);
    const days = screen.getByRole('spinbutton', { name: 'Number of days' }) as HTMLInputElement;
    expect(days.value).toBe('7');
    fireEvent.change(days, { target: { value: '' } });
    expect(days.value).toBe('');
    fireEvent.change(days, { target: { value: '3' } });
    fireEvent.change(days, { target: { value: '30' } });
    expect(days.value).toBe('30');
    fireEvent.change(days, { target: { value: '0' } });
    fireEvent.blur(days);
    expect(days.value).toBe('1');
    fireEvent.change(days, { target: { value: '99999' } });
    fireEvent.blur(days);
    expect(days.value).toBe('3650');
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'all',
      when: [{ field: 'saved', days: 3650 }],
    });
  });

  it('marks a chosen tag without aria-pressed on a non-button', async () => {
    const index = library();
    const { state } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="tag"]')!);
    const field = screen.getByRole('combobox', { name: 'Add a tag' });
    fireEvent.change(field, { target: { value: 'bread' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    const chip = document.querySelector('[data-smart-value="bread"]')!;
    expect(chip.tagName).toBe('SPAN');
    expect(chip.hasAttribute('aria-pressed')).toBe(false);
    expect(chip.hasAttribute('data-on')).toBe(true);
  });

  it('counts matches once per rule change, not on every render', async () => {
    const index = library();
    const spy = vi.spyOn(index, 'matchesFor');
    const { state } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="read"]')!);
    const calls = spy.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    // Typing in the sentence field changes no rule.
    const sentence = screen.getByRole('textbox', { name: 'Describe what belongs here' });
    for (const value of ['a', 'ar', 'art']) fireEvent.change(sentence, { target: { value } });
    expect(spy.mock.calls.length).toBe(calls);
  });

  it('offers the other collections, never the space itself', async () => {
    const index = library();
    const { state } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="collection"]')!);
    const field = document.querySelector('[data-smart-condition="collection"]') as HTMLElement;
    expect(within(field).getByRole('button', { name: 'Kitchen' })).toBeTruthy();
    expect(within(field).queryByRole('button', { name: 'Reading' })).toBeNull();
  });
});

describe('a sentence to a rule', () => {
  const reply = (status: number, body: unknown) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    const asker = (): AskDeps => ({
      endpoint: 'http://stack/functions/v1/assistant-rule',
      fetch: fetch as unknown as typeof globalThis.fetch,
      token: async () => 'token',
    });
    return { fetch, asker };
  };

  it('fills the chips with the suggestion, says what it could not use, and saves only on Save', async () => {
    const index = library();
    const { state, organize } = app(index);
    const { fetch, asker } = reply(200, {
      status: 'ok',
      rule: {
        v: 1,
        match: 'all',
        when: [
          { field: 'kind', in: ['article'] },
          { field: 'saved', days: 7 },
        ],
      },
      summary: 'Articles saved in the last 7 days',
      unmatched: ['interesting'],
    });
    open(index, state, asker);
    const sentence = screen.getByRole('textbox', { name: 'Describe what belongs here' });
    fireEvent.change(sentence, { target: { value: 'interesting articles from this week' } });
    await click(screen.getByRole('button', { name: 'Suggest a rule' }));
    expect(fetch).toHaveBeenCalledOnce();
    const body = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.sentence).toBe('interesting articles from this week');
    expect(body.collections).toEqual([{ id: ids.kitchen, name: 'Kitchen' }]);

    const note = document.querySelector('[data-smart-ask="ok"]')!;
    // The summary is the rule in the editor's own words, not the model's wording.
    expect(note.textContent).toContain('Suggested: Article · Saved in the last 7 days');
    expect(note.textContent).toContain('Couldn’t use: interesting');
    expect(
      document.querySelector('[data-smart-condition="kind"] [aria-pressed="true"]')?.textContent,
    ).toBe('Article');
    expect(
      (screen.getByRole('spinbutton', { name: 'Number of days' }) as HTMLInputElement).value,
    ).toBe('7');
    expect(preview()).toContain('2 items match now');
    expect(organize.setCollectionRule).not.toHaveBeenCalled();

    // The suggestion can be changed by hand before it is saved.
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Number of days' }), {
      target: { value: '30' },
    });
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'all',
      when: [
        { field: 'kind', in: ['article'] },
        { field: 'saved', days: 30 },
      ],
    });
  });

  it('says plainly when no rule came back, and keeps the chips for doing it by hand', async () => {
    const index = library();
    const { state } = app(index);
    const { asker } = reply(422, { error: 'not_a_rule', unmatched: ['cheap things'] });
    open(index, state, asker);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe what belongs here' }), {
      target: { value: 'cheap things' },
    });
    await click(screen.getByRole('button', { name: 'Suggest a rule' }));
    const note = document.querySelector('[data-smart-ask="error"]')!;
    expect(note.textContent).toContain(t('smart.ask.error.not_a_rule'));
    expect(note.textContent).toContain('Couldn’t use: cheap things');
    expect(document.querySelector('[data-smart-add="kind"]')).not.toBeNull();
  });
});

describe('the smart_spaces switch', () => {
  it('is in Settings, says rules keep working, and writes ai_features.smart_spaces', async () => {
    expect(AI_SWITCHES).toContain('smart_spaces');
    const { state } = app(library());
    render(wrap(state, <AiSettings />));
    const toggle = screen.getByRole('switch', { name: 'Smart spaces from a sentence' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const row = toggle.closest('li')!;
    // One line; More shows the rest.
    await click(within(row).getByRole('button', { name: 'More' }));
    expect(row.textContent).toContain('smart spaces you made keep filling');
    expect(row.textContent).toContain('edit their rules by hand');
    await click(toggle);
    expect(state.account.write).toHaveBeenCalledWith('user_settings', undefined, {
      ai_features: { smart_spaces: false },
    });
  });

  it('off: no sentence, and a rule is still edited by hand and removed with Undo', async () => {
    const rule: SmartRule = { v: 1, match: 'all', when: [{ field: 'kind', in: ['article'] }] };
    const index = library(rule);
    const { state, organize, notify } = app(index, { ...ALL_ON, smart_spaces: false });
    const dialog = open(index, state);
    expect(within(dialog).getByText('Rule for “Reading”')).toBeTruthy();
    expect(document.querySelector('[data-smart-sentence]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Suggest a rule' })).toBeNull();
    expect(preview()).toContain('2 items match now');

    // "How it was saved" is the Kind picker's second section, not a field of its own.
    expect(document.querySelector('[data-smart-add="type"]')).toBeNull();
    const kind = document.querySelector('[data-smart-condition="kind"]') as HTMLElement;
    const savedAs = within(kind).getByRole('group', { name: 'How it was saved' });
    await click(within(savedAs).getByRole('button', { name: 'Image' }));
    expect(kind.querySelector('[data-smart-pick-both]')?.textContent).toContain(
      t('smart.pick.both'),
    );
    await click(screen.getByRole('radio', { name: 'Any condition' }));
    expect(kind.querySelector('[data-smart-pick-both]')?.textContent).toBe('Either one is enough.');
    expect(preview()).toContain('3 items match now');
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenLastCalledWith(ids.reading, {
      v: 1,
      match: 'any',
      when: [
        { field: 'kind', in: ['article'] },
        { field: 'type', in: ['image'] },
      ],
    });
    expect(notify).toHaveBeenLastCalledWith('Rule saved');

    cleanup();
    open(index, state);
    await click(screen.getByRole('button', { name: 'Remove rule' }));
    expect(organize.setCollectionRule).toHaveBeenLastCalledWith(ids.reading, null);
    const [message, opts] = notify.mock.lastCall as [string, { action: { run(): void } }];
    expect(message).toBe('Reading is an ordinary collection again');
    opts.action.run();
    expect(organize.setCollectionRule).toHaveBeenLastCalledWith(ids.reading, rule);
  });
});

describe('a smart space says so', () => {
  it('on its Home card, with its matches counted', () => {
    const index = library({ v: 1, match: 'all', when: [{ field: 'kind', in: ['article'] }] });
    const reading = index.collectionById.get(ids.reading)!;
    const kitchen = index.collectionById.get(ids.kitchen)!;
    const shown = index.query({ kind: 'collection', id: ids.reading }, {}, NOW, {
      timeZone: 'UTC',
      firstWeekday: 1,
    });
    render(
      <Shell app={fakeApp(index)} looks={looksOf(index)}>
        <CollectionCard collection={reading} items={shown} parent={null} />
        <CollectionCard collection={kitchen} items={[]} parent={null} />
      </Shell>,
    );
    const card = document.querySelector(`[data-collection-card="${ids.reading}"]`)!;
    expect(card.textContent).toContain('2 items');
    expect(card.querySelector('[data-smart-mark]')?.textContent).toContain('Smart space');
    const plain = document.querySelector(`[data-collection-card="${ids.kitchen}"]`)!;
    expect(plain.querySelector('[data-smart-mark]')).toBeNull();
  });
});

describe('the editor after the design review (SR 26, 30)', () => {
  it('offers Article, Product and Video once, as kinds, and writes a saved-as pick as the type condition', async () => {
    const index = library();
    const { state, organize } = app(index);
    open(index, state);
    expect(document.querySelector('[data-smart-add="type"]')).toBeNull();
    await click(document.querySelector('[data-smart-add="kind"]')!);
    const kind = document.querySelector('[data-smart-condition="kind"]') as HTMLElement;
    const what = within(kind).getByRole('group', { name: 'What the page is' });
    const how = within(kind).getByRole('group', { name: 'How it was saved' });
    for (const name of ['Article', 'Product', 'Video']) {
      expect(within(what).getByRole('button', { name })).toBeTruthy();
      expect(within(how).queryByRole('button', { name })).toBeNull();
    }
    await click(within(how).getByRole('button', { name: 'Image' }));
    expect(preview()).toContain('1 item matches now');
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'all',
      when: [{ field: 'type', in: ['image'] }],
    });
  });

  it('shows Read as its two values with no "is not", and reads a stored negated one as the other value', async () => {
    const index = library({ v: 1, match: 'all', when: [{ field: 'read', is: true, not: true }] });
    const { state, organize } = app(index);
    open(index, state);
    const read = document.querySelector('[data-smart-condition="read"]') as HTMLElement;
    expect(within(read).queryByRole('radio', { name: 'Is not' })).toBeNull();
    expect(
      within(read).getByRole('radio', { name: 'Not read yet' }).getAttribute('aria-checked'),
    ).toBe('true');
    await click(save());
    expect(organize.setCollectionRule).toHaveBeenCalledWith(ids.reading, {
      v: 1,
      match: 'all',
      when: [{ field: 'read', is: false }],
    });
  });

  it('stops offering Read and Saved recently once each is used', async () => {
    const index = library();
    const { state } = app(index);
    open(index, state);
    await click(document.querySelector('[data-smart-add="read"]')!);
    expect(document.querySelector('[data-smart-add="read"]')).toBeNull();
    await click(document.querySelector('[data-smart-add="saved"]')!);
    expect(document.querySelector('[data-smart-add="saved"]')).toBeNull();
    expect(document.querySelector('[data-smart-add="tag"]')).not.toBeNull();
    // Taken out again, it is offered again.
    await click(screen.getByRole('button', { name: 'Remove the Read condition' }));
    expect(document.querySelector('[data-smart-add="read"]')).not.toBeNull();
  });

  it('opens on the sentence, else the first condition, else the first field to add', () => {
    const index = library();
    open(index, app(index).state);
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Describe what belongs here' }),
    );
    cleanup();
    const ruled = library({ v: 1, match: 'all', when: [{ field: 'kind', in: ['article'] }] });
    open(ruled, app(ruled, { ...ALL_ON, smart_spaces: false }).state);
    expect((document.activeElement as HTMLElement).dataset.smartValue).toBe('article');
    cleanup();
    open(index, app(index, { ...ALL_ON, smart_spaces: false }).state);
    expect((document.activeElement as HTMLElement).dataset.smartAdd).toBe('kind');
  });

  it('shows a spinner on Suggest a rule while it waits, and marks it busy', async () => {
    const index = library();
    const { state } = app(index);
    let answer: (r: Response) => void = () => {};
    const asker = (): AskDeps => ({
      endpoint: 'http://stack/functions/v1/assistant-rule',
      fetch: (() => new Promise<Response>((r) => (answer = r))) as unknown as typeof fetch,
      token: async () => 'token',
    });
    open(index, state, asker);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe what belongs here' }), {
      target: { value: 'articles' },
    });
    await click(screen.getByRole('button', { name: 'Suggest a rule' }));
    const button = screen.getByRole('button', { name: 'Suggest a rule' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('[data-smart-spinner]')).not.toBeNull();
    await act(async () => {
      answer(new Response(JSON.stringify({ error: 'refused' }), { status: 422 }));
    });
    expect(button.hasAttribute('aria-busy')).toBe(false);
    expect(button.querySelector('[data-smart-spinner]')).toBeNull();
  });

  it('keeps Save and the matches in a footer outside the scrolling body, with four pictures at most', async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      id: uuid7(),
      type: 'image',
      title: `Photo ${i}`,
      created_at: new Date(NOW).toISOString(),
      deleted_at: null,
    })) as Row[];
    const index = new LibraryIndex(
      {
        items: many,
        collections: [
          { id: ids.reading, name: 'Reading', parent_id: null, sort_key: 'a', deleted_at: null },
        ] as Row[],
        item_collections: [],
        item_tags: [],
        reading_content: [],
      },
      NOW,
    );
    open(index, app(index).state);
    await click(document.querySelector('[data-smart-add="saved"]')!);
    const footer = document.querySelector('[data-dialog-footer]')!;
    expect(footer.contains(save())).toBe(true);
    expect(footer.contains(document.querySelector('[data-smart-preview]'))).toBe(true);
    expect(footer.closest('.overflow-y-auto')).toBeNull();
    expect(save().textContent).toBe('Save rule · 6 items');
    expect(footer.querySelectorAll('[data-smart-thumb]')).toHaveLength(4);
    expect(footer.querySelector('.smart-thumb-more')?.textContent).toBe('+2');
  });

  it('says when nothing matches, and Save says so too', async () => {
    const index = library();
    open(index, app(index).state);
    await click(document.querySelector('[data-smart-add="read"]')!);
    await click(screen.getByRole('radio', { name: 'Read' }));
    expect(preview()).toBe('Nothing matches yet');
    expect(save().textContent).toBe('Save rule · 0 items');
  });
});

describe('a smart space is marked on its page (SR 31, 32, 36)', () => {
  it('shows a Smart pill with the rule in the editor’s words, and Edit rule opens the editor', async () => {
    const rule: SmartRule = {
      v: 1,
      match: 'all',
      when: [
        { field: 'type', in: ['image'] },
        { field: 'saved', days: 7 },
      ],
    };
    const index = library(rule);
    const { state } = app(index);
    render(wrap(state, <SmartMeta collection={index.collectionById.get(ids.reading)!} />));
    const pill = document.querySelector('[data-smart-pill]')!;
    expect(pill.querySelector('.smart-pill-label')?.textContent).toBe('Smart');
    expect(pill.querySelector('[data-smart-summary]')?.textContent).toBe(
      'Image · Saved in the last 7 days',
    );
    const edit = screen.getByRole('button', {
      name: 'Edit rule: Image · Saved in the last 7 days',
    });
    await click(edit);
    expect(document.querySelector('[data-smart-dialog]')).not.toBeNull();
  });

  it('marks a card the rule brought in "Auto" beside ones added by hand, and not those', () => {
    const rule: SmartRule = { v: 1, match: 'all', when: [{ field: 'kind', in: ['article'] }] };
    const [byHand, byRule] = items;
    const index = new LibraryIndex(
      {
        items,
        collections: [
          {
            id: ids.reading,
            name: 'Reading',
            parent_id: null,
            sort_key: 'a',
            deleted_at: null,
            rule,
          },
        ] as Row[],
        item_collections: [
          { id: uuid7(), item_id: byHand.id, collection_id: ids.reading, deleted_at: null },
        ] as Row[],
        item_tags: [],
        reading_content: [],
      },
      NOW,
    );
    const { state } = app(index);
    const Probe = ({ item }: { item: Row }) => (
      <span data-probe={item.id}>{useRuleOnly(item) ? 'auto' : 'hand'}</span>
    );
    render(
      wrap(
        state,
        <PageContext.Provider value={{ collectionId: ids.reading } as PageContextValue}>
          <Probe item={byHand} />
          <Probe item={byRule} />
          <Probe item={items[2]} />
          <AutoMark item={byHand} />
          <AutoMark item={byRule} />
        </PageContext.Provider>,
      ),
    );
    expect(document.querySelectorAll('[data-mark="auto"]')).toHaveLength(1);
    expect(document.querySelector('[data-mark="auto"]')?.textContent).toBe('AutoAdded by the rule');
    const said = (id: string) => document.querySelector(`[data-probe="${id}"]`)!.textContent;
    expect(said(byHand.id)).toBe('hand');
    expect(said(byRule.id)).toBe('auto');
    // Not in the space at all: no mark either.
    expect(said(items[2].id)).toBe('hand');
    cleanup();
    // Off a smart space's page, never.
    render(wrap(state, <AutoMark item={byRule} />));
    expect(document.querySelector('[data-mark="auto"]')).toBeNull();
    cleanup();
    // A space that is all rule marks nothing: the pill says it already.
    const allRule = library(rule);
    render(
      wrap(
        app(allRule).state,
        <PageContext.Provider value={{ collectionId: ids.reading } as PageContextValue}>
          <AutoMark item={byRule} />
        </PageContext.Provider>,
      ),
    );
    expect(document.querySelector('[data-mark="auto"]')).toBeNull();
  });
});

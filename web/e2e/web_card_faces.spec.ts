// e2e:web_card_faces (WP-10.22, R-18 to R-22, 07 §4.5): on Home every kind wears its Home face:
// a product its catalog plate, a note its notepad, a link the website card, an
// image with a note its glass strip with the note's first words, a lot its countdown card.
// Holding the pointer on a card for 2.2 s types "Saved …" into its corner row. A collection whose
// page chose sticky notes for notes shows its notes as sticky notes. WP-10.55: a page that says
// it is an article wears the reading card ("site · section", "By author · N min read"), a recipe
// its index card; with the `kind` switch off (Settings, AI and automation) both are website cards.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { card, findCard, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, seedLots, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const desk = uuid7();

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-card-faces');
  const { account } = seeded;
  await seedLots(account);
  // An image with a note (R-20): its first words go in the glass strip.
  await account.editNote(seeded.ids.rug, 'Wow very nice. Ask about the blue one too.');
  // A collection whose page wears sticky notes for its notes (R-47).
  await account.write('collections', desk, { name: 'Desk', sort_key: 'z', parent_id: null });
  const reminder = uuid7();
  await account.write('items', reminder, { type: 'note', title: 'Call the framer' });
  await account.editNote(reminder, 'Ask for the oak moulding');
  await account.addToCollection(reminder, desk);
  await account.write('page_blocks', pageBlockId(desk), {
    collection_id: desk,
    parent_id: null,
    kind: 'page',
    sort_key: null,
    block_props: { card_faces: { note: 'sticky' } },
  });
  // Pages that say what they are (0039), already looked up (the preview queue leaves them).
  const checked = new Date().toISOString();
  await account.write('items', uuid7(), {
    type: 'bookmark',
    title: 'The quiet return of the reading room',
    source_url: 'https://magazine.example.com/culture/reading-rooms',
    source_site_name: 'The Magazine',
    source_theme_color: '#1f4e79',
    source_kind: 'article',
    source_kind_by: 'page',
    source_author: 'Ada Lovelace',
    source_section: 'Culture',
    source_facts: { minutes: 9, word_count: 2070 },
    preview_checked_at: checked,
  });
  await account.write('items', uuid7(), {
    type: 'bookmark',
    title: 'Brown butter tomato tart',
    source_url: 'https://recipes.example.com/tomato-tart',
    source_site_name: 'Kitchen Notes',
    source_kind: 'recipe',
    source_kind_by: 'page',
    source_facts: { minutes: 45, ingredients: 9, yield: '6 servings' },
    preview_checked_at: checked,
  });
  await account.sync();
  await account.upload();
  await account.sync();

  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** The face a grid card wears, by its title. */
async function faceOf(title: string): Promise<string | null> {
  await findCard(page, title);
  return page.evaluate(
    (s) => document.querySelector(s)?.closest('[data-item]')?.getAttribute('data-face') ?? null,
    card(title),
  );
}

/** Whether a card, by its title, has an element matching `inner`. */
const has = (title: string, inner: string) =>
  page.evaluate(
    (s, i) => document.querySelector(s)?.closest('[data-item]')?.querySelector(i) != null,
    card(title),
    inner,
  );

test('Home gives every kind its own face', async () => {
  expect(await faceOf('Linen curtain, oat')).toBe('catalog');
  expect(await has('Linen curtain, oat', '.catalog-plate')).toBe(true);

  expect(await faceOf('Packing list')).toBe('notepad');
  expect(await has('Packing list', '[data-face-body="notepad"]')).toBe(true);

  // A saved page: the website card, the top of its screenshot as its cover.
  expect(await faceOf('Lisbon tram map')).toBe('site');
  expect(await has('Lisbon tram map', '[data-look="screenshot"]')).toBe(true);

  expect(await faceOf('Jack Stands')).toBe('countdown');
  expect(await has('Jack Stands', '[data-countdown]')).toBe(true);
});

test('an image with a note shows the note’s first words in its glass strip', async () => {
  expect(await faceOf('Kilim rug, faded red')).toBe('glass');
  const strip = await page.evaluate(
    (s) =>
      document
        .querySelector(s)
        ?.closest('[data-item]')
        ?.querySelector('[data-caption="glass"] [data-note-snippet]')?.textContent ?? null,
    card('Kilim rug, faded red'),
  );
  expect(strip).toContain('Wow very nice.');
});

test('holding the pointer on a card for 2.2 s shows when it was saved', async () => {
  // A picture card: the notepad and word placards print the date in their own top line.
  const title = 'Kilim rug, faded red';
  await findCard(page, title);
  const host = `[data-item][aria-label="${title}"]`;
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), host);
  await page.hover(host);
  await new Promise((resolve) => setTimeout(resolve, 2200));
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector(s)?.querySelector('[data-saved-date="in"]');
      return el?.textContent === 'Saved today';
    },
    host,
    5_000,
  );
  // It sits in the corner row, after the marks.
  expect(
    await page.evaluate(
      (s) =>
        document.querySelector(s)?.querySelector('[data-corner-row] [data-saved-date]') != null,
      host,
    ),
  ).toBe(true);
  await page.mouse.move(1, 1);
  await waitFor(
    page,
    (s) => document.querySelector(s)?.querySelector('[data-saved-date]') == null,
    host,
    5_000,
  );
});

test('a collection that chose sticky notes shows its notes as sticky notes', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), desk);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await waitFor(
    page,
    () =>
      document.querySelector('[data-item][aria-label="Call the framer"][data-face="sticky"]') !==
      null,
    undefined,
    30_000,
  );
  expect(
    await page.evaluate(
      () =>
        document
          .querySelector('[data-item][aria-label="Call the framer"] [data-sticky]')
          ?.textContent?.includes('Ask for the oak moulding') ?? false,
    ),
  ).toBe(true);
});

test('a page that says what it is wears its kind’s face, until the kind switch is off', async () => {
  await page.evaluate(() => (location.hash = '#/all'));
  const reading = 'The quiet return of the reading room';
  expect(await faceOf(reading)).toBe('reading');
  const words = await page.evaluate(
    (s) =>
      document.querySelector(s)?.closest('[data-item]')?.querySelector('[data-reading-words]')
        ?.textContent ?? null,
    card(reading),
  );
  expect(words).toContain('The Magazine · Culture');
  expect(words).toContain('By Ada Lovelace · 9 min read');
  expect(await faceOf('Brown butter tomato tart')).toBe('recipe');
  expect(await has('Brown butter tomato tart', '[data-recipe-facts]')).toBe(true);

  // Off: website cards again; the facts stay stored.
  const { account } = seeded;
  await account.write('user_settings', account.userId, { ai_features: { kind: false } });
  await account.sync();
  await page.reload();
  await waitFor(
    page,
    (title) =>
      document.querySelector(`[data-item][aria-label="${title}"]`)?.getAttribute('data-face') ===
      'site',
    reading,
    30_000,
  );
  expect(await faceOf('Brown butter tomato tart')).toBe('site');
  await account.write('user_settings', account.userId, {
    ai_features: { kind: true, kind_on_at: new Date().toISOString() },
  });
  await account.sync();
});

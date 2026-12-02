// e2e:web_auctions (WP-10.26, R-34 to R-36, 07 §4.8): Auctions lists the saved lots by end time,
// the house on each row as a muted label with a dot in the house's color (never a group header),
// an end time read over an hour ago never shows as fresh, and the view, always in priority order
// (WP-10.37; `#/plan` leads there), ranks lots, moves them, takes a max bid, and the Mac reads
// every change. Auctions starts on cards (Grid); these checks use its List layout, the table.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { planEntryId } from '../src/core/plan';
import { click, hasText, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, seedLots, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let lots: Record<string, string>;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-auctions');
  lots = await seedLots(seeded.account);
  web = await startWeb();
  page = await web.open('#/all');
  // Desktop first (F16): the Priority view's max-bid column shows at desktop widths; a narrow pane
  // folds the row and shows only a max bid that is already set.
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** The rows on screen: title, section, house label and dot color, urgency, meta and countdown. */
const rows = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-lot]')].map((li) => ({
      title: li.querySelector('.lot-title')?.textContent ?? '',
      section: li.closest('[data-section]')?.getAttribute('data-section') ?? null,
      house: li.querySelector('.house-badge-name')?.textContent ?? null,
      dot: li.querySelector<HTMLElement>('[data-house-dot]')?.style.backgroundColor ?? null,
      urgency: li.getAttribute('data-urgency'),
      meta: li.querySelector('.lot-meta')?.textContent ?? '',
      stale: li.querySelector('[data-col="ends"] [data-countdown]')?.getAttribute('data-stale'),
      tiers: li.querySelectorAll('[aria-label="Priority"] button').length,
      text: li.innerText,
    })),
  );

/** Clicks a button by its accessible name inside the row that shows `row`. */
const inRow = (row: string, label: string) =>
  page.evaluate(
    (r, l) => {
      const li = [...document.querySelectorAll<HTMLElement>('[data-lot]')].find((x) =>
        x.innerText.includes(r),
      );
      const b = li?.querySelector<HTMLButtonElement>(`button[aria-label="${l}"]`);
      b?.scrollIntoView({ block: 'center' });
      b?.click();
      return Boolean(b);
    },
    row,
    label,
  );

async function entry(itemId: string) {
  await seeded.account.sync();
  return seeded.account.store.row('plan_entries', planEntryId(itemId));
}

test('Auctions shows its lots as cards, and in its List layout as the table', async () => {
  await page.evaluate(() => (location.hash = '#/auctions'));
  await hasText(page, 'Jack Stands');
  await waitFor(
    page,
    () => document.querySelector('[data-auctions-layout="grid"] [data-item]') !== null,
    undefined,
  );
  await click(page, 'Layout');
  await click(page, 'List', '[role="radio"]');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-lot]') !== null, undefined);
});

test('Auctions lists the lots by end time, each with its house as a label, never a header', async () => {
  await hasText(page, 'Jack Stands');
  await hasText(page, 'Vintage Lamp and Ceiling Light');
  const headings = await page.evaluate(() =>
    [...document.querySelectorAll('main h2')].map((h) => (h as HTMLElement).innerText.trim()),
  );
  // The open lots end in 3 and 4 days: Later; the closed HiBid lot is folded under Ended.
  expect(headings.some((h) => h.startsWith('Later'))).toBe(true);
  expect(headings.some((h) => h.startsWith('Ended'))).toBe(true);
  for (const house of ['Enlisted Auctions', 'Watts Auctions Realty Appraisals', 'B & H Auction'])
    expect(headings.some((h) => h.startsWith(house))).toBe(false);

  const shown = await rows();
  expect(shown.map((r) => r.title)).toEqual(['Jack Stands', 'Vintage Lamp and Ceiling Light']);
  expect(shown[0]).toMatchObject({
    section: 'later',
    house: 'Enlisted Auctions',
    dot: 'rgb(190, 30, 46)',
    urgency: 'calm',
    tiers: 4,
  });
  // Saved before the color was recorded: the house comes from the domain.
  expect(shown[1]).toMatchObject({
    house: 'Watts Auctions Realty Appraisals',
    dot: 'rgb(193, 38, 46)',
  });

  // Ended lots unfold dimmed, with their final bid and no tiers.
  await page.evaluate(() =>
    document.querySelector<HTMLButtonElement>('[data-section="ended"] h2 button')?.click(),
  );
  await hasText(page, 'Acroprint Time Clock');
  const clock = (await rows()).find((r) => r.title === 'Acroprint Time Clock');
  expect(clock).toMatchObject({
    section: 'ended',
    urgency: 'ended',
    house: 'B & H Auction',
    tiers: 0,
  });
  // The price kind is set in capitals (CSS), which innerText reports.
  expect(clock?.text.toLowerCase()).toContain('final bid');
});

test('an end time read more than an hour ago is never shown as fresh', async () => {
  // seedLots records every end time as read an hour before the run started.
  const jacks = (await rows()).find((r) => r.title === 'Jack Stands');
  expect(jacks?.meta).toMatch(/as of /);
  expect(jacks?.stale).toBe('true');
});

test('a tier set on Auctions puts the lot on the Priority view, and the Mac reads it', async () => {
  expect(await inRow('Jack Stands', 'Put in tier A')).toBe(true);
  const a = await poll(
    () => entry(lots.jacks),
    (e) => e?.tier === 'A',
  );
  expect(a).toMatchObject({ tier: 'A', target_kind: 'item', item_id: lots.jacks, set_by: 'user' });

  // The lot moves to its tier, first; the old addresses lead to the same view.
  await waitFor(
    page,
    () => document.querySelector('[data-section="tier-A"] [data-lot]') !== null,
    undefined,
  );
  await page.evaluate(() => (location.hash = '#/plan'));
  await hasText(page, 'Tier A');
  await page.evaluate(() => (location.hash = '#/auctions?view=priority'));
  await hasText(page, 'Tier A');
  expect(await inRow('Vintage Lamp and Ceiling Light', 'Put in tier A')).toBe(true);
  await waitFor(page, () => document.querySelector('[data-section="later"]') === null, undefined);

  // The lamp went to the end of A; move it up.
  expect(await inRow('Vintage Lamp and Ceiling Light', 'Move up')).toBe(true);
  const moved = await poll(
    async () => [await entry(lots.lampLot), await entry(lots.jacks)],
    ([lamp, jacks]) => String(lamp?.sort_key) < String(jacks?.sort_key),
  );
  expect(String(moved[0]?.sort_key) < String(moved[1]?.sort_key)).toBe(true);

  // Max bid.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Max bid for Jack Stands"]',
    )!;
    input.focus();
  });
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  const bid = await poll(
    () => entry(lots.jacks),
    (e) => e?.max_bid != null,
  );
  expect(Number(bid?.max_bid)).toBe(40);
  expect(bid?.currency).toBe('USD');

  // A click on the current tier takes it off the list.
  expect(await inRow('Jack Stands', 'Take off the priority list')).toBe(true);
  const off = await poll(
    () => entry(lots.jacks),
    (e) => e?.tier == null,
  );
  expect(off?.tier ?? null).toBeNull();
});

// e2e:release_save (release record): signs the release account in from the options page and saves
// the fixture image with a note through Firefox's real context menu and the HUD. The rows stay on
// the server for the other clients (the Mac app, the iPhone app). Skipped without the account.
// Run: SKIP_BUILD=1 SAVER_E2E_DIST=<copy of a build> SAVER_USER_EMAIL=… SAVER_USER_PASSWORD=…
//      SAVER_USER_ID=… SAVER_EVIDENCE_DIR=<dir> vitest run --config vitest.e2e.config.ts release_save
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { TestStack } from '../src/sync/testing/stack';
import { extensionLog, hudCards, poll, signIn } from './acquire_helpers';
import { clickContextMenuItem } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

type Row = Record<string, unknown>;

const email = process.env.SAVER_USER_EMAIL;
const password = process.env.SAVER_USER_PASSWORD;
const userId = process.env.SAVER_USER_ID;
const evidence = process.env.SAVER_EVIDENCE_DIR;
const NOTE = process.env.SAVER_NOTE ?? 'Release check 2026-10-12: hallway lamp';
const enabled = !!(email && password && userId);

const stack = new TestStack();
let harness: Harness;
let failed = false;

beforeAll(async () => {
  if (!enabled) return;
  harness = await startHarness();
  await signIn(harness, email!, password!);
});

afterEach((context) => {
  if (context.task.result?.state === 'fail') failed = true;
});

afterAll(async () => {
  if (failed && harness) console.log(await extensionLog(harness).catch(String));
  await harness?.close();
});

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${userId}`, ...filter }) as Promise<Row[]>;

function hudPoint(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const cards = [
      ...(document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll<HTMLElement>('.card') ?? []),
    ];
    const el = cards.at(-1)?.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
  }, selector);
}

async function clickInHud(page: Page, selector: string): Promise<void> {
  await waitFor(
    page,
    (sel) => {
      const cards = document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll('.card');
      return !!cards?.[cards.length - 1]?.querySelector(sel);
    },
    selector,
  );
  const at = await hudPoint(page, selector);
  if (!at) throw new Error(`the HUD has no ${selector}`);
  await page.mouse.click(at.x, at.y);
}

test.skipIf(!enabled)('saves the fixture image with a note for the release account', async () => {
  const page = await harness.browser.newPage();
  const url = harness.fixtureUrl('menus/page.html');
  await page.goto(url);
  await page.waitForFunction(() => {
    const img = document.getElementById('target') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  const at = await page.evaluate(() => {
    const r = document.getElementById('target')!.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + r.height / 2 };
  });
  await clickContextMenuItem(harness.browser, page, harness.extensionId, 'save-image', at);

  const cards = await poll(
    () => hudCards(page),
    (list) => list.some((c) => c.phase !== 'saving'),
  );
  const card = cards.find((c) => c.phase !== 'saving')!;
  expect(card.phase).toBe('saved');
  await clickInHud(page, 'button[data-action="add-note"]');
  await page.keyboard.type(NOTE);
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, '05a-firefox-hud-note.png') });
  }
  await clickInHud(page, 'button[data-action="save-note"]');

  const [item] = await poll(
    () => select('items', { id: `eq.${card.item}` }),
    (rows) => rows[0]?.body_md === NOTE,
  );
  expect(item).toMatchObject({
    type: 'image',
    captured_by: 'extension',
    source_url: url,
    body_md: NOTE,
  });
  const assets = await poll(
    () => select('assets', { item_id: `eq.${card.item}` }),
    (rows) => rows.some((a) => a.role === 'original' && a.state === 'uploaded'),
    60_000,
  ).catch(() => select('assets', { item_id: `eq.${card.item}` }));
  const original = assets.find((a) => a.role === 'original');
  expect(original).toMatchObject({ mime: 'image/png' });
  console.log(
    JSON.stringify({ item: card.item, asset: original?.id, state: original?.state, url }),
  );
  if (evidence) await page.screenshot({ path: join(evidence, '05a-firefox-saved.png') });
  await page.close();
});

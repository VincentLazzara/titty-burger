// @vitest-environment jsdom
// vitest:cutout_consent (WP-10.68 review, 2026-11-17; reversed by the user, 2026-12-01): the
// library no longer asks before it cuts out product photos. The user, of the "Cut out product
// photos with fal.ai?" card: "gets prompted EVERY fkn time. why would it NOT be on? Why would I
// care about that text?".
//
// Why it came back: the card showed while this browser's setting was on but not `agreed`, and that
// was the state of every new browser (nothing stored), of a setting kept from the in-browser model,
// of a browser after Sign Out (it deletes the setting with the local library), and of every load
// where neither button was pressed: the card kept no record of being shown and had no way out but
// "Turn on" or "Not now" (which turned cut-outs off). The choice was saved when a button was
// pressed (the last case below checks the round trip), so the card came back wherever no button had
// been pressed in that browser profile for that account.
//
// Now cut-outs run by default on every browser and nothing asks. Settings has one switch, and only
// that switch turning them off keeps them off.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CutoutQueue } from '@/core/cutouts/queue';
import {
  CutoutsContext,
  cutoutsRun,
  normalizeCutoutSettings,
  readCutoutSettings,
  writeCutoutSettings,
  type CutoutSettings,
} from '@/data/cutouts';
import en from '@/messages/en.json';
import { WebLocalDB } from '@/prefs/db';
import { CutoutSettings as CutoutSettingsSection } from './CutoutSettings';

afterEach(cleanup);

const IDLE = { phase: 'idle', reason: null, engine: 'remote', done: 0, total: 0, itemId: null };
const queue = {
  status: () => IDLE,
  subscribe: () => () => undefined,
} as unknown as CutoutQueue;

let n = 0;
/** A browser profile of its own for one account: a fresh user id, so a fresh database. */
const freshUser = () => `u-cutouts-${++n}-${Date.now()}`;

/** A load of the library in that browser: the setting as SignedIn reads it. */
async function load(userId: string): Promise<CutoutSettings> {
  const local = new WebLocalDB(userId);
  try {
    return await readCutoutSettings(local);
  } finally {
    local.close();
  }
}

/** Settings, saving through the browser's database as SignedIn does. */
function settings(userId: string, start: CutoutSettings) {
  let current = start;
  const local = new WebLocalDB(userId);
  const writes: Promise<unknown>[] = [];
  const view = () => (
    <CutoutsContext.Provider
      value={{
        queue,
        settings: current,
        setSettings: (u) => {
          current = u(current);
          writes.push(writeCutoutSettings(local, current));
          r.rerender(view());
        },
      }}
    >
      <CutoutSettingsSection />
    </CutoutsContext.Provider>
  );
  const r = render(view());
  return {
    saved: async () => {
      await Promise.all(writes);
      local.close();
    },
  };
}

describe('cut-outs run with nothing to answer', () => {
  it('a new browser cuts out on its first load and every load after, with nothing pressed', async () => {
    const user = freshUser();
    for (let i = 0; i < 3; i++) expect(cutoutsRun(await load(user))).toBe(true);
  });

  it('after Sign Out (which deletes the setting) and back in, cut-outs still run', async () => {
    const user = freshUser();
    const local = new WebLocalDB(user);
    await writeCutoutSettings(local, { enabled: true });
    await local.delete();
    expect(cutoutsRun(await load(user))).toBe(true);
  });

  it('every setting stored before 2026-12-01 runs, except the Settings switch turned off', () => {
    const run = (raw: unknown) => cutoutsRun(normalizeCutoutSettings(raw));
    // The in-browser model's setting, which showed the card.
    expect(run({ enabled: true, backend: 'auto', noted: true })).toBe(true);
    // On but never answered: the card's own state.
    expect(run({ enabled: true, agreed: false })).toBe(true);
    // The card's "Not now": the user asks why it would not be on.
    expect(run({ enabled: false, agreed: false })).toBe(true);
    // The in-browser model turned off (a heavy download then, gone since ADR-0021).
    expect(run({ enabled: false, backend: 'cpu', noted: true })).toBe(true);
    // "Turn on", or the switch turned on.
    expect(run({ enabled: true, agreed: true })).toBe(true);
    // The switch turned off after it was on: the user's own choice in Settings, kept.
    expect(run({ enabled: false, agreed: true })).toBe(false);
    expect(run(undefined)).toBe(true);
    expect(run('junk')).toBe(true);
  });

  it('the catalog has no consent card, and nothing in it names fal.ai', () => {
    const keys = Object.keys(en);
    expect(keys.filter((k) => k.startsWith('cutouts.consent'))).toEqual([]);
    expect(
      Object.entries(en)
        .filter(([, v]) => /fal\.ai/i.test(v))
        .map(([k]) => k),
    ).toEqual([]);
  });
});

describe('Settings: one switch', () => {
  it('shows on by default, says nothing about fal.ai, and is the one way off', async () => {
    const user = freshUser();
    const ui = settings(user, await load(user));
    const section = screen.getByTestId('cutout-settings');
    expect(section.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(section.textContent).not.toMatch(/fal\.ai/i);
    const sw = screen.getByRole('switch', { name: 'Cut out product photos' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await ui.saved();
    cleanup();
    // Off holds across a reload.
    const reloaded = await load(user);
    expect(cutoutsRun(reloaded)).toBe(false);
    const again = settings(user, reloaded);
    const sw2 = screen.getByRole('switch', { name: 'Cut out product photos' });
    expect(sw2.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw2);
    await again.saved();
    expect(cutoutsRun(await load(user))).toBe(true);
  });
});

// vitest:shown_image (WP-10.63, ADR-0021 §1): which picture an item shows, from the shared cases in
// tools/fixtures/shown-image-cases.json (SaverCore adopts them in a Mac WP). shownAsset is the one
// rule; every surface's picker (the card's, the catalog plate's, a web page's preview, a video's
// poster) shows the chosen version too when there is a valid one, and never a version otherwise.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { readFixture } from '../../test/fixtures';
import {
  cardAsset,
  catalogAsset,
  chosenAsset,
  fullAsset,
  previewAsset,
  shownAsset,
  VERSION_ROLES,
} from './media';

interface Case {
  name: string;
  item: Row;
  details: Row | null;
  assets: Row[];
  shown: string | null;
}

const { cases } = readFixture<{ cases: Case[] }>('shown-image-cases.json');

describe('shownAsset (tools/fixtures/shown-image-cases.json)', () => {
  it('has the cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
  });

  for (const c of cases) {
    it(c.name, () => {
      const got = shownAsset(c.item, c.assets, c.details ?? undefined);
      expect(got?.id ?? null).toBe(c.shown);
      expect(fullAsset(c.item, c.assets, c.details ?? undefined)?.id ?? null).toBe(c.shown);
      const chosen = chosenAsset(c.item, c.assets);
      if (chosen) {
        // A valid choice wins on every surface.
        expect(chosen.id).toBe(c.shown);
        expect(cardAsset(c.item, c.assets, c.details ?? undefined)?.id).toBe(c.shown);
        expect(catalogAsset(c.item, c.assets, c.details ?? undefined).asset?.id).toBe(c.shown);
        expect(previewAsset(c.item, c.assets)?.id).toBe(c.shown);
      } else {
        // No fallback shows a version.
        for (const pick of [
          cardAsset(c.item, c.assets, c.details ?? undefined),
          cardAsset(c.item, c.assets),
          catalogAsset(c.item, c.assets, c.details ?? undefined).asset,
          previewAsset(c.item, c.assets),
        ]) {
          expect(VERSION_ROLES.has(String(pick?.role))).toBe(false);
        }
      }
    });
  }
});

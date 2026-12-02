// vitest:attention_assets (phase 8, WP-10.12): which failed asset rows Needs attention lists,
// against tools/fixtures/attention-asset-cases.json (shared with tools/syncsim and SaverCore).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assetNeedsAttention } from './engine';

interface Case {
  name: string;
  role: string;
  state: string;
  asset_failed: boolean;
}

const { cases } = JSON.parse(
  readFileSync(
    new URL('../../../tools/fixtures/attention-asset-cases.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

describe('attention-asset-cases.json', () => {
  it('has cases for both answers', () => {
    expect(new Set(cases.map((c) => c.asset_failed))).toEqual(new Set([true, false]));
  });

  it.each(cases)('$name', (c) => {
    expect(assetNeedsAttention({ id: 'a', role: c.role, state: c.state })).toBe(c.asset_failed);
  });
});

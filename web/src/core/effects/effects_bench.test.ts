// A timing check for the effects engine (WP-10.64), skipped unless EFFECTS_BENCH=1 so CI never
// runs it: each effect's first preset over a 2048 × 1366 image, the largest a bake draws
// (ADR-0021 §3), best of three after a warm-up. In web/:
// `EFFECTS_BENCH=1 npx vitest run src/core/effects/effects_bench.test.ts --silent=false`.
// The target is well under 2 s per bake in a worker.
import { describe, expect, it } from 'vitest';
import { EFFECTS, presetSpec } from './registry';
import { renderEffect } from './render';
import type { Rgba } from './types';

function photoLike(w: number, h: number): Rgba {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      const o = (y * w + x) * 4;
      const disc = (u - 0.5) ** 2 + (v - 0.5) ** 2 < 0.08;
      data[o] = disc ? 30 : 200 * u + 30;
      data[o + 1] = disc ? 30 : 180 * v + 40;
      data[o + 2] = disc ? 40 : 160 + 60 * Math.sin(u * 20);
      data[o + 3] = u < 0.1 && v < 0.1 ? 0 : 255;
    }
  }
  return { width: w, height: h, data };
}

describe.skipIf(process.env.EFFECTS_BENCH !== '1')('renderEffect at 2048 px', () => {
  it('times each effect', () => {
    const src = photoLike(2048, 1366);
    const rows: string[] = [];
    for (const def of EFFECTS) {
      const spec = presetSpec(def.id);
      renderEffect(src, spec);
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        renderEffect(src, spec);
        best = Math.min(best, performance.now() - t);
      }
      rows.push(`${def.id.padEnd(16)} ${best.toFixed(0).padStart(6)} ms`);
      expect(best).toBeLessThan(2000);
    }
    console.log(rows.join('\n'));
  }, 300_000);
});

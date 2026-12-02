// vitest:effects (WP-10.64, ADR-0021 §3): the effects engine. Every effect and preset, drawn over a
// synthetic image (gradients, a dark disc, a white block, a transparent corner and a half-
// transparent band), gives the bytes pinned in effects_hashes.json, so a change to how an effect
// draws is a deliberate one (it bumps EffectSpec.v when stored versions would no longer remake
// the same). `UPDATE=1 npx vitest run src/core/effects/effects.test.ts` rewrites the pins.
//
// The properties: the same input gives the same bytes and the source is never changed; a blank
// (transparent) source, or one that is all paper, gives plain paper; sizes scale with the image,
// so the same scene at twice the size has about the same ink coverage; a param left out takes the
// preset's value, and one out of range or of the wrong type is clamped or replaced; a stored spec
// read back with readSpec draws the same.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GLYPHS, RAMP } from './glyphs';
import { EFFECTS, presetSpec, readSpec } from './registry';
import { effectParams, parseHex, renderEffect } from './render';
import type { EffectId, EffectSpec, Rgba } from './types';

const HASHES = fileURLToPath(new URL('./effects_hashes.json', import.meta.url));

/** The test scene at any size, drawn in relative coordinates so sizes show the same picture. */
function scene(w: number, h: number): Rgba {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      let r = 255 * u;
      let g = 255 * v;
      let b = 255 * (1 - (u + v) / 2);
      let a = 255;
      const dx = (u - 0.62) * w;
      const dy = (v - 0.55) * h;
      const rad = 0.24 * Math.min(w, h);
      if (dx * dx + dy * dy < rad * rad) [r, g, b] = [28, 30, 44];
      if (u > 0.08 && u < 0.34 && v > 0.58 && v < 0.9) [r, g, b] = [255, 255, 255];
      if (u < 0.2 && v < 0.25) a = 0;
      else if (u < 0.2 && v < 0.4) a = 128;
      const o = (y * w + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { width: w, height: h, data };
}

const solid = (w: number, h: number, rgba: [number, number, number, number]): Rgba => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width: w, height: h, data };
};

const sha = (img: Rgba) =>
  createHash('sha256').update(`${img.width}x${img.height}:`).update(img.data).digest('hex');

const ALL: { effect: EffectId; preset: string }[] = EFFECTS.flatMap((d) =>
  d.presets.map((p) => ({ effect: d.id, preset: p.id })),
);
const label = (c: { effect: string; preset: string }) => `${c.effect}/${c.preset}`;

/** Effects whose ink falls on the bright parts (black source = paper). */
const inksBright = (spec: EffectSpec) => {
  const p = effectParams(spec);
  if (spec.effect === 'crt') return true;
  if (spec.effect === 'ascii') {
    const c = parseHex(p.paper)!;
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 128;
  }
  return spec.effect === 'bitmap' && p.invert === true;
};

/** The largest channel difference from `rgb` over the image. */
function maxDiff(img: Rgba, rgb: readonly number[]): number {
  let m = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(img.data[i + c]! - rgb[c]!));
  }
  return m;
}

const meanLuma = (img: Rgba) => {
  let s = 0;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
  return s / (d.length / 4) / 255;
};

describe('effects engine', () => {
  it('draws every effect and preset to the pinned bytes', () => {
    const src = scene(240, 160);
    const got: Record<string, string> = {};
    for (const c of ALL) {
      const out = renderEffect(src, presetSpec(c.effect, c.preset));
      expect([out.width, out.height]).toEqual([240, 160]);
      got[label(c)] = sha(out);
    }
    if (process.env.UPDATE === '1') {
      writeFileSync(HASHES, `${JSON.stringify(got, null, 2)}\n`);
      return;
    }
    const pinned = JSON.parse(readFileSync(HASHES, 'utf8')) as Record<string, string>;
    expect(got).toEqual(pinned);
  });

  it('covers all nine effects with 2–4 controls each', () => {
    expect(EFFECTS.map((e) => e.id).sort()).toEqual(
      [
        'ascii',
        'bitmap',
        'crt',
        'dither',
        'halftone',
        'ink_bleed',
        'noisy_halftone',
        'overprint',
        'riso',
      ].sort(),
    );
    for (const e of EFFECTS) {
      expect(e.controls.length).toBeGreaterThanOrEqual(2);
      expect(e.controls.length).toBeLessThanOrEqual(4);
    }
  });

  it('is deterministic, leaves the source alone and draws every pixel opaque', () => {
    const src = scene(120, 90);
    const before = sha(src);
    for (const c of ALL) {
      const spec = presetSpec(c.effect, c.preset);
      const a = renderEffect(src, spec);
      const b = renderEffect({ ...src, data: new Uint8ClampedArray(src.data) }, spec);
      expect(sha(a), label(c)).toBe(sha(b));
      for (let i = 3; i < a.data.length; i += 4) {
        if (a.data[i] !== 255) throw new Error(`${label(c)}: pixel ${(i - 3) / 4} not opaque`);
      }
    }
    expect(sha(src)).toBe(before);
  });

  it('draws plain paper over a transparent source (a cut-out’s background)', () => {
    const blank = solid(160, 120, [90, 20, 200, 0]);
    for (const c of ALL) {
      const spec = presetSpec(c.effect, c.preset);
      const out = renderEffect(blank, spec);
      if (c.effect === 'crt') {
        expect(maxDiff(out, [0, 0, 0]), label(c)).toBe(0);
        continue;
      }
      const paper = parseHex(effectParams(spec).paper)!;
      // The paper's own texture darkens it by at most 7%; any ink would be far more.
      expect(maxDiff(out, paper), label(c)).toBeLessThanOrEqual(Math.ceil(0.07 * 255));
      if (['dither', 'bitmap', 'ascii'].includes(c.effect)) expect(maxDiff(out, paper)).toBe(0);
    }
  });

  it('draws plain paper over a white source, and ink-on-bright effects over a black one', () => {
    for (const c of ALL) {
      const spec = presetSpec(c.effect, c.preset);
      const bright = inksBright(spec);
      const out = renderEffect(
        solid(140, 100, bright ? [0, 0, 0, 255] : [255, 255, 255, 255]),
        spec,
      );
      if (c.effect === 'crt') {
        expect(maxDiff(out, [0, 0, 0]), label(c)).toBe(0);
        continue;
      }
      const paper = parseHex(effectParams(spec).paper)!;
      expect(maxDiff(out, paper), label(c)).toBeLessThanOrEqual(Math.ceil(0.07 * 255));
    }
  });

  it('scales sizes with the image: twice the size, about the same ink coverage', () => {
    const small = scene(500, 330);
    const large = scene(1000, 660);
    for (const c of ALL) {
      const spec = presetSpec(c.effect, c.preset);
      const a = meanLuma(renderEffect(small, spec));
      const b = meanLuma(renderEffect(large, spec));
      expect(Math.abs(a - b), `${label(c)}: ${a.toFixed(3)} vs ${b.toFixed(3)}`).toBeLessThan(0.02);
    }
  });

  it('a param left out takes the preset’s value; no preset means the first', () => {
    const src = scene(150, 100);
    for (const c of ALL) {
      const full = renderEffect(src, presetSpec(c.effect, c.preset));
      const bare = renderEffect(src, { effect: c.effect, preset: c.preset, params: {}, v: 1 });
      expect(sha(bare), label(c)).toBe(sha(full));
    }
    const first = renderEffect(src, presetSpec('riso'));
    expect(sha(renderEffect(src, { effect: 'riso', preset: null, params: {}, v: 1 }))).toBe(
      sha(first),
    );
    expect(sha(renderEffect(src, { effect: 'riso', preset: 'gone', params: {}, v: 1 }))).toBe(
      sha(first),
    );
    // One changed key, the rest from the preset.
    const sparse: EffectSpec = { effect: 'halftone', preset: 'lines', params: { cell: 14 }, v: 1 };
    expect(effectParams(sparse)).toEqual({ ...presetSpec('halftone', 'lines').params, cell: 14 });
    expect(sha(renderEffect(src, sparse))).not.toBe(
      sha(renderEffect(src, presetSpec('halftone', 'lines'))),
    );
  });

  it('clamps out-of-range numbers and replaces values of the wrong type', () => {
    const src = scene(150, 100);
    const at = (params: EffectSpec['params']) =>
      sha(renderEffect(src, { effect: 'halftone', preset: 'newsprint', params, v: 1 }));
    expect(at({ cell: 1e9 })).toBe(at({ cell: 32 }));
    expect(at({ cell: -5 })).toBe(at({ cell: 4 }));
    expect(
      at({ cell: 'twelve', inks: ['not a colour'], paper: 7 as unknown as string, shape: 'star' }),
    ).toBe(at({}));
    expect(at({ cell: '12' })).toBe(at({ cell: 12 }));
    expect(at({ inks: ['#1B1B1B'] })).toBe(at({ inks: ['#1b1b1b'] }));
    // CRT's tint: null is monochrome off, not "use the preset's".
    const crt = (tint: string | null | undefined) =>
      sha(
        renderEffect(src, {
          effect: 'crt',
          preset: 'amber',
          params: tint === undefined ? {} : { tint },
          v: 1,
        }),
      );
    expect(crt(null)).toBe(
      sha(
        renderEffect(src, {
          effect: 'crt',
          preset: 'arcade',
          params: { cell: 5, scan: 0.5, glow: 0.6, contrast: 1.2 },
          v: 1,
        }),
      ),
    );
    expect(crt('bogus')).toBe(crt(undefined));
  });

  it('reads a stored spec back unchanged, and it draws the same', () => {
    const src = scene(120, 80);
    for (const c of ALL) {
      const spec = presetSpec(c.effect, c.preset);
      const stored: unknown = JSON.parse(JSON.stringify(spec));
      const back = readSpec(stored);
      expect(back, label(c)).toEqual(spec);
      expect(sha(renderEffect(src, back!))).toBe(sha(renderEffect(src, spec)));
    }
    const custom: EffectSpec = {
      effect: 'dither',
      preset: null,
      params: { method: 'floyd', inks: ['#123456'], extra: 'kept' },
      v: 1,
    };
    expect(readSpec(JSON.parse(JSON.stringify(custom)))).toEqual(custom);
    expect(readSpec({ ...custom, v: 2 })).toBeNull();
    expect(readSpec({ ...custom, effect: 'sepia' })).toBeNull();
  });

  it('handles a one-pixel image and very thin strips', () => {
    for (const [w, h] of [
      [1, 1],
      [1, 50],
      [64, 1],
    ] as const) {
      for (const c of ALL) {
        const out = renderEffect(scene(w, h), presetSpec(c.effect, c.preset));
        expect(out.data.length, label(c)).toBe(w * h * 4);
      }
    }
  });

  it('draws ASCII glyphs that get denser along the ramp', () => {
    expect(GLYPHS.length).toBe(RAMP.length);
    const ink = GLYPHS.map((rows) =>
      rows.reduce((n, r) => n + r.toString(2).split('1').length - 1, 0),
    );
    for (let i = 1; i < ink.length; i++) expect(ink[i]).toBeGreaterThan(ink[i - 1]!);
  });
});

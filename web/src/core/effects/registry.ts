// The effects, their presets and controls (WP-10.64, ADR-0021 §3), from the approved mockups
// (Design artifact "Image Effects Editor", 2026-11-15). Sizes are at REF_SIDE (types.ts). The
// engine (render.ts) reads params by these keys; the editor draws these presets and controls.
import type { EffectDef, EffectId, EffectParams, EffectSpec, Ink } from './types';

const contrast = {
  kind: 'range',
  key: 'contrast',
  min: 0.5,
  max: 2,
  step: 0.05,
  unit: 'num',
} as const;

export const EFFECTS: readonly EffectDef[] = [
  {
    id: 'halftone',
    usesInks: true,
    presets: [
      {
        id: 'newsprint',
        params: {
          shape: 'dot',
          cell: 9,
          angle: 45,
          contrast: 1.15,
          inks: ['#1b1b1b'],
          paper: '#f1ece1',
        },
      },
      {
        id: 'big_dots',
        params: {
          shape: 'dot',
          cell: 18,
          angle: 30,
          contrast: 1.2,
          inks: ['#3255a4'],
          paper: '#f4efe4',
        },
      },
      {
        id: 'lines',
        params: {
          shape: 'line',
          cell: 8,
          angle: 0,
          contrast: 1.2,
          inks: ['#c8323c'],
          paper: '#f6f1e7',
        },
      },
      {
        id: 'squares',
        params: {
          shape: 'square',
          cell: 12,
          angle: 0,
          contrast: 1.1,
          inks: ['#1b1b1b'],
          paper: '#ffe800',
        },
      },
    ],
    controls: [
      { kind: 'choice', key: 'shape', options: ['dot', 'line', 'square'] },
      { kind: 'range', key: 'cell', min: 4, max: 32, step: 1, unit: 'px' },
      { kind: 'range', key: 'angle', min: 0, max: 90, step: 1, unit: 'deg' },
      contrast,
    ],
  },
  {
    id: 'noisy_halftone',
    usesInks: true,
    presets: [
      {
        id: 'teal_grain',
        params: {
          cell: 8,
          angle: 45,
          grain: 0.7,
          contrast: 1.2,
          inks: ['#1c8c86'],
          paper: '#ece9e0',
        },
      },
      {
        id: 'pink_press',
        params: {
          cell: 6,
          angle: 15,
          grain: 0.5,
          contrast: 1.25,
          inks: ['#d93f7a'],
          paper: '#f6e3ea',
        },
      },
      {
        id: 'soot',
        params: {
          cell: 5,
          angle: 45,
          grain: 0.9,
          contrast: 1.3,
          inks: ['#222222'],
          paper: '#efebe2',
        },
      },
    ],
    controls: [
      { kind: 'range', key: 'cell', min: 4, max: 20, step: 1, unit: 'px' },
      { kind: 'range', key: 'grain', min: 0, max: 1, step: 0.05, unit: 'pct' },
      contrast,
    ],
  },
  {
    id: 'riso',
    usesInks: true,
    presets: [
      {
        id: 'pink_blue',
        params: {
          inks: ['#ff48b0', '#0078bf'],
          paper: '#f4efe4',
          screen: 'grain',
          cell: 3,
          misreg: 4,
          grain: 0.5,
          contrast: 1.15,
        },
      },
      {
        id: 'sunflower_blue',
        params: {
          inks: ['#ffb511', '#3255a4'],
          paper: '#f4efe4',
          screen: 'grain',
          cell: 3,
          misreg: 4,
          grain: 0.5,
          contrast: 1.15,
        },
      },
      {
        id: 'orange_teal',
        params: {
          inks: ['#ff6c2f', '#00838a'],
          paper: '#f4efe4',
          screen: 'grain',
          cell: 3,
          misreg: 5,
          grain: 0.5,
          contrast: 1.15,
        },
      },
      {
        id: 'dots',
        params: {
          inks: ['#ff48b0', '#0078bf'],
          paper: '#f4efe4',
          screen: 'dots',
          cell: 8,
          misreg: 3,
          grain: 0.3,
          contrast: 1.1,
        },
      },
    ],
    controls: [
      { kind: 'choice', key: 'screen', options: ['grain', 'dots'] },
      { kind: 'range', key: 'cell', min: 1, max: 14, step: 1, unit: 'px' },
      { kind: 'range', key: 'misreg', min: 0, max: 14, step: 0.5, unit: 'px' },
      { kind: 'range', key: 'grain', min: 0, max: 1, step: 0.05, unit: 'pct' },
    ],
  },
  {
    id: 'overprint',
    usesInks: true,
    presets: [
      {
        id: 'cmy',
        params: {
          inks: ['#00a0e9', '#e4007f', '#ffe100'],
          paper: '#fbf8f1',
          cell: 9,
          misreg: 5,
          grain: 0.15,
          contrast: 1.1,
        },
      },
      {
        id: 'neon',
        params: {
          inks: ['#ff48b0', '#ffe800', '#00a95c'],
          paper: '#fbf8f1',
          cell: 9,
          misreg: 6,
          grain: 0.15,
          contrast: 1.1,
        },
      },
      {
        id: 'duo_shift',
        params: {
          inks: ['#f15060', '#3255a4'],
          paper: '#f4efe4',
          cell: 8,
          misreg: 10,
          grain: 0.2,
          contrast: 1.15,
        },
      },
    ],
    controls: [
      { kind: 'range', key: 'cell', min: 4, max: 20, step: 1, unit: 'px' },
      { kind: 'range', key: 'misreg', min: 0, max: 20, step: 0.5, unit: 'px' },
      contrast,
    ],
  },
  {
    id: 'dither',
    usesInks: true,
    presets: [
      {
        id: 'ink_on_cream',
        params: { method: 'bayer4', scale: 4, inks: ['#1d1f22'], paper: '#f3eee3', contrast: 1.1 },
      },
      {
        id: 'game_boy',
        params: {
          method: 'floyd',
          scale: 4,
          inks: ['#0f380f', '#306230', '#8bac0f'],
          paper: '#9bbc0f',
          contrast: 1.1,
        },
      },
      {
        id: 'blueprint',
        params: { method: 'bayer8', scale: 3, inks: ['#0b3d91'], paper: '#e8eef8', contrast: 1.1 },
      },
      {
        id: 'classic_mac',
        params: {
          method: 'atkinson',
          scale: 3,
          inks: ['#000000'],
          paper: '#ffffff',
          contrast: 1.2,
        },
      },
    ],
    controls: [
      { kind: 'choice', key: 'method', options: ['bayer4', 'bayer8', 'floyd', 'atkinson'] },
      { kind: 'range', key: 'scale', min: 1, max: 10, step: 1, unit: 'px' },
      contrast,
    ],
  },
  {
    id: 'bitmap',
    usesInks: true,
    presets: [
      {
        id: 'one_bit',
        params: { scale: 3, threshold: 0.55, inks: ['#000000'], paper: '#ffffff', contrast: 1.1 },
      },
      {
        id: 'chunky',
        params: { scale: 6, threshold: 0.55, inks: ['#1b1b1b'], paper: '#f4efe4', contrast: 1.1 },
      },
      {
        id: 'inverse',
        params: {
          scale: 3,
          threshold: 0.6,
          inks: ['#141414'],
          paper: '#f2f2f2',
          contrast: 1.1,
          invert: true,
        },
      },
    ],
    controls: [
      { kind: 'range', key: 'scale', min: 1, max: 12, step: 1, unit: 'px' },
      { kind: 'range', key: 'threshold', min: 0.1, max: 0.9, step: 0.01, unit: 'pct' },
    ],
  },
  {
    id: 'ink_bleed',
    usesInks: true,
    presets: [
      {
        id: 'stamp',
        params: {
          spread: 4,
          amount: 0.5,
          rough: 0.6,
          inks: ['#c8323c'],
          paper: '#f4efe4',
          contrast: 1.2,
        },
      },
      {
        id: 'sumi',
        params: {
          spread: 5,
          amount: 0.55,
          rough: 0.5,
          inks: ['#1a1a1a'],
          paper: '#efe9dc',
          contrast: 1.2,
        },
      },
      {
        id: 'blue_ink',
        params: {
          spread: 3,
          amount: 0.45,
          rough: 0.7,
          inks: ['#24409a'],
          paper: '#f6f3ec',
          contrast: 1.2,
        },
      },
    ],
    controls: [
      { kind: 'range', key: 'spread', min: 1, max: 12, step: 1, unit: 'px' },
      { kind: 'range', key: 'amount', min: 0.1, max: 0.9, step: 0.01, unit: 'pct' },
      { kind: 'range', key: 'rough', min: 0, max: 1, step: 0.05, unit: 'pct' },
    ],
  },
  {
    id: 'ascii',
    usesInks: true,
    presets: [
      {
        id: 'terminal',
        params: { cell: 12, color: 'ink', inks: ['#4dff88'], paper: '#07110a', contrast: 1.2 },
      },
      {
        id: 'paper',
        params: { cell: 12, color: 'ink', inks: ['#2a2620'], paper: '#f3eee3', contrast: 1.2 },
      },
      {
        id: 'photo_colours',
        params: { cell: 10, color: 'source', inks: ['#2a2620'], paper: '#f3eee3', contrast: 1.15 },
      },
    ],
    controls: [
      { kind: 'choice', key: 'color', options: ['ink', 'source'] },
      { kind: 'range', key: 'cell', min: 6, max: 26, step: 1, unit: 'px' },
      contrast,
    ],
  },
  {
    id: 'crt',
    usesInks: false,
    presets: [
      { id: 'arcade', params: { cell: 5, scan: 0.55, glow: 0.5, tint: null, contrast: 1.1 } },
      { id: 'amber', params: { cell: 5, scan: 0.5, glow: 0.6, tint: '#ffb000', contrast: 1.2 } },
      {
        id: 'green_screen',
        params: { cell: 4, scan: 0.5, glow: 0.6, tint: '#33ff66', contrast: 1.2 },
      },
    ],
    controls: [
      { kind: 'range', key: 'cell', min: 3, max: 12, step: 1, unit: 'px' },
      { kind: 'range', key: 'scan', min: 0, max: 1, step: 0.05, unit: 'pct' },
      { kind: 'range', key: 'glow', min: 0, max: 1, step: 0.05, unit: 'pct' },
    ],
  },
];

/** The ink and paper library (riso-like inks first, then papers). */
export const INKS: readonly Ink[] = [
  { id: 'fluorescent_pink', hex: '#ff48b0' },
  { id: 'blue', hex: '#0078bf' },
  { id: 'yellow', hex: '#ffe800' },
  { id: 'teal', hex: '#00838a' },
  { id: 'orange', hex: '#ff6c2f' },
  { id: 'green', hex: '#00a95c' },
  { id: 'purple', hex: '#765ba7' },
  { id: 'bright_red', hex: '#f15060' },
  { id: 'medium_blue', hex: '#3255a4' },
  { id: 'black', hex: '#1b1b1b' },
  { id: 'cream_paper', hex: '#f4efe4', paper: true },
  { id: 'white_paper', hex: '#ffffff', paper: true },
  { id: 'kraft_paper', hex: '#d6bf98', paper: true },
  { id: 'black_paper', hex: '#141414', paper: true },
];

export function effectDef(id: EffectId): EffectDef {
  const def = EFFECTS.find((e) => e.id === id);
  if (!def) throw new Error(`unknown effect ${id}`);
  return def;
}

const cloneParams = (p: EffectParams): EffectParams =>
  JSON.parse(JSON.stringify(p)) as EffectParams;

/** The spec of an effect's preset (the first preset when `presetId` is omitted). */
export function presetSpec(id: EffectId, presetId?: string): EffectSpec {
  const def = effectDef(id);
  const preset = (presetId && def.presets.find((p) => p.id === presetId)) || def.presets[0]!;
  return { effect: id, preset: preset.id, params: cloneParams(preset.params), v: 1 };
}

/**
 * A stored `edit_params` read back as a spec, or null when it is not one this build can draw
 * (an unknown effect or a newer `v`). Unknown keys in `params` are kept.
 */
export function readSpec(editParams: unknown): EffectSpec | null {
  if (!editParams || typeof editParams !== 'object') return null;
  const e = editParams as Record<string, unknown>;
  if (e.v !== 1 || typeof e.effect !== 'string') return null;
  if (!EFFECTS.some((d) => d.id === e.effect)) return null;
  if (!e.params || typeof e.params !== 'object' || Array.isArray(e.params)) return null;
  const preset = typeof e.preset === 'string' ? e.preset : null;
  return {
    effect: e.effect as EffectId,
    preset,
    params: cloneParams(e.params as EffectParams),
    v: 1,
  };
}

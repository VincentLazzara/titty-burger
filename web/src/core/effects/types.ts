// Image effects (WP-10.64, ADR-0021 §3): the shared types. An effect is baked into a new image
// version; what made it is kept in the asset's `edit_params` as an EffectSpec, so "Remake from
// these settings" can reopen the editor exactly where it was. Every size in `params` (cell,
// misregistration, spread, pixel size …) is in pixels at a 1000 px long side (REF_SIDE) and scales
// with the image, so the editor's preview and the full-size file look the same.
import type { Rgba } from '@/core/cutouts/treatment';

export type { Rgba };

/** The long side, in pixels, that size parameters are measured against. */
export const REF_SIDE = 1000;

/** The effect ids, as stored in `edit_params.effect` and named by `effects.name.<id>`. */
export type EffectId =
  | 'halftone'
  | 'noisy_halftone'
  | 'riso'
  | 'overprint'
  | 'dither'
  | 'bitmap'
  | 'ink_bleed'
  | 'ascii'
  | 'crt';

/**
 * An effect's parameters. Colours are `#rrggbb`. `inks` (1–4 colours, darkest role first where it
 * matters) and `paper` are present for every effect except `crt`.
 */
export interface EffectParams {
  inks?: string[];
  paper?: string;
  contrast?: number;
  [key: string]: number | string | string[] | boolean | null | undefined;
}

/** What made an effect version: the asset's `edit_params`. */
export interface EffectSpec {
  effect: EffectId;
  /** The preset it started from; null once a control or ink was changed ("Custom"). */
  preset: string | null;
  params: EffectParams;
  /** The spec's version; a change to how an effect draws bumps it. */
  v: 1;
}

export interface RangeControl {
  kind: 'range';
  key: string;
  min: number;
  max: number;
  step: number;
  /** How the value reads: pixels (at REF_SIDE), degrees, a percentage of 0–1, or a plain number. */
  unit: 'px' | 'deg' | 'pct' | 'num';
}

export interface ChoiceControl {
  kind: 'choice';
  key: string;
  /** Values; each is named by `effects.option.<effect>.<key>.<value>`. */
  options: string[];
}

export type EffectControl = RangeControl | ChoiceControl;

export interface EffectPreset {
  /** Named by `effects.preset.<effect>.<id>`. */
  id: string;
  params: EffectParams;
}

export interface EffectDef {
  id: EffectId;
  /** The first preset is the default. */
  presets: EffectPreset[];
  /** 2–4 controls; each is named by `effects.control.<key>`. */
  controls: EffectControl[];
  /** False for CRT: no ink or paper slots. */
  usesInks: boolean;
}

export interface Ink {
  /** Named by `effects.ink.<id>`. */
  id: string;
  hex: string;
  /** A paper colour (offered in the paper slot first) rather than an ink. */
  paper?: boolean;
}

// How a styled page header or background was made (WP-10.65, ADR-0021 §4): the effect it was
// baked with and the picture it was baked from. It is kept in the page block's props (`cover_fx`
// beside `cover_media`, `fx` inside a `media` backdrop), never on the collection_media row: the
// row's columns are the server's (0032) and change only through a migration. Restyling starts from
// `source`, not from the baked file, so effects never stack; a source this browser cannot find
// falls back to the baked file itself. Kept apart from style.ts so the page effects helpers can
// use it without an import cycle.
import { readSpec } from '@/core/effects/registry';
import type { EffectSpec } from '@/core/effects/types';

/** The picture a styled header or background was made from. */
export type FxSource =
  /** A library item's picture (the page's `cover`, an image backdrop). */
  | { kind: 'item'; id: string }
  /** A version of an item (the version strip's "Use as page header"). */
  | { kind: 'asset'; id: string; item_id: string }
  /** Another collection_media row of the page (an uploaded header). */
  | { kind: 'media'; id: string };

export interface MediaFx {
  source: FxSource | null;
  /** The effect it was baked with; null when the picture was copied as it is. */
  spec: EffectSpec | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null);
/** A spec's params stay small: props are at most 64 KiB in all (editor.ts MAX_PROPS_BYTES). */
const MAX_SPEC_CHARS = 4096;

function readSource(v: unknown): FxSource | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const own = id(r.id);
  if (!own) return null;
  if (r.kind === 'item' || r.kind === 'media') return { kind: r.kind, id: own };
  if (r.kind === 'asset') {
    const item = id(r.item_id);
    return item ? { kind: 'asset', id: own, item_id: item } : null;
  }
  return null;
}

/** A stored `cover_fx` or backdrop `fx`, or undefined when it is not one. */
export function readMediaFx(v: unknown): MediaFx | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const source = readSource(r.source);
  let spec: EffectSpec | null = null;
  if (r.spec != null) {
    spec = readSpec(r.spec);
    if (!spec || JSON.stringify(spec).length > MAX_SPEC_CHARS) return undefined;
  }
  if (!source && !spec) return undefined;
  return { source, spec };
}

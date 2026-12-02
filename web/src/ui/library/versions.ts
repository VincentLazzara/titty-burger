// An item's image versions (WP-10.63, ADR-0021 §1 and §3): what the version strip of the item
// panel lists, and what choosing one writes to `items.shown_asset_id`.
//
// - Original: the item's own photo (its cover). Choosing it writes shown_asset_id = the cover
//   ("Use original" in the new UI): polish_params.use_original is left alone (ADR-0021 §1).
// - Cut-out: for a product or lot, its card image (the newest uploaded `polished` asset, on the
//   catalog plate). Choosing it clears shown_asset_id, so the card follows the newest cut-out again
//   after a padding change or a Re-run (pinning one polished asset would keep an old one on the
//   card). An item that has only the raw cut-out (role `cutout`) lists that, and choosing it names it.
// - Effects: each baked effect (role `effect`), newest first, named from its edit_params through
//   the string catalog (`effects.name.*`, `effects.preset.<effect>.*`, or Custom), so a version is
//   never an unlabelled picture (ADR-0021 §1); a name the user typed (`label`) wins. Only effects
//   can be deleted, and one whose edit_params this build can read can be remade (WP-10.64).
import type { Row } from '@saver/extension/sync/merge';
import { EFFECTS as REGISTRY, readSpec } from '@/core/effects/registry';
import { compareCreated } from '@/core/instant';
import type { EffectId } from '@/core/effects/types';
import { hasMessage, t } from '@/messages/t';
import { isListing, originalAsset, polishedAsset, shownAsset, usesOriginal } from './media';

export type VersionKind = 'original' | 'cutout' | 'effect';

export interface Version {
  /** The tile's key: the asset's id. */
  id: string;
  kind: VersionKind;
  asset: Row;
  label: string;
  /**
   * What "Show this on the card" writes to shown_asset_id: an asset id, or null for today's rule
   * (the newest cut-out).
   */
  show: string | null;
  /** Its bytes are on the server: it can be shown on the card (the server checks that too). */
  showable: boolean;
  /** Only an effect can be deleted (migration 0045), and never while it is the shown version. */
  deletable: boolean;
  /** Its settings can be opened again in the effects editor. */
  remakeable: boolean;
}

/** The effects the engine has (ADR-0021 §3); their names are `effects.name.<id>`. */
export const EFFECTS: readonly EffectId[] = REGISTRY.map((e) => e.id);

const live = (a: Row) => a.deleted_at == null && a.state !== 'failed';
const imageish = (a: Row) => typeof a.mime === 'string' && a.mime.startsWith('image/');

// By the instant, not the text (core/instant.ts): a version just made here has no created_at yet.
function newerFirst(a: Row, b: Row): number {
  const c = compareCreated(a, b);
  if (c !== 0) return -c;
  return String(a.id) > String(b.id) ? -1 : 1;
}

const params = (a: Row): Record<string, unknown> =>
  a.edit_params && typeof a.edit_params === 'object' && !Array.isArray(a.edit_params)
    ? (a.edit_params as Record<string, unknown>)
    : {};

/**
 * An effect version's name: the user's, else "<effect> · <preset>" through the catalog
 * (`effects.name.<effect>`, `effects.preset.<effect>.<preset>`), "<effect> · Custom" when its
 * controls or inks were changed (preset null, WP-10.64), and "Effect" for an effect this build
 * does not know.
 */
export function effectLabel(asset: Row): string {
  const typed = typeof asset.label === 'string' ? asset.label.trim() : '';
  if (typed) return typed;
  const p = params(asset);
  const effect = typeof p.effect === 'string' ? p.effect : '';
  if (!hasMessage(`effects.name.${effect}`)) return t('versions.effect');
  return effectName(effect, typeof p.preset === 'string' ? p.preset : null);
}

/** "<effect> · <preset>", or "<effect> · Custom" for a null or unknown preset. */
export function effectName(effect: string, preset: string | null): string {
  const key = `effects.preset.${effect}.${preset}`;
  return t('versions.effectPreset', {
    effect: t(`effects.name.${effect}`),
    preset: preset && hasMessage(key) ? t(key) : t('effects.editor.custom'),
  });
}

/** The versions of an item, in the strip's order: Original, Cut-out, then effects newest first. */
export function versionsOf(item: Row, assets: Row[] | undefined): Version[] {
  const out: Version[] = [];
  const original = originalAsset(item, assets);
  if (original) {
    out.push({
      id: String(original.id),
      kind: 'original',
      asset: original,
      label: t('versions.original'),
      show: String(original.id),
      showable: true,
      deletable: false,
      remakeable: false,
    });
  }
  const mine = (assets ?? []).filter((a) => a.item_id === item.id && live(a) && imageish(a));
  const polished = isListing(item) ? polishedAsset(assets) : null;
  const raw = mine.filter((a) => a.role === 'cutout' && a.state === 'uploaded').sort(newerFirst)[0];
  const cut = polished ?? raw ?? null;
  if (cut) {
    out.push({
      id: String(cut.id),
      kind: 'cutout',
      asset: cut,
      label: t('versions.cutout'),
      show: polished ? null : String(cut.id),
      showable: true,
      deletable: false,
      remakeable: false,
    });
  }
  for (const a of mine.filter((x) => x.role === 'effect').sort(newerFirst)) {
    out.push({
      id: String(a.id),
      kind: 'effect',
      asset: a,
      label: effectLabel(a),
      show: String(a.id),
      showable: a.state === 'uploaded',
      deletable: true,
      remakeable: readSpec(a.edit_params) !== null,
    });
  }
  return out;
}

/** The id of the version the card shows now, or null when it shows none of them. */
export function shownVersionId(
  item: Row,
  assets: Row[] | undefined,
  details: Row | undefined,
  versions: Version[],
): string | null {
  const shown = shownAsset(item, assets, details);
  return shown && versions.some((v) => v.id === shown.id) ? String(shown.id) : null;
}

/**
 * The write that shows `v` on the card: shown_asset_id, and for the cut-out of an item that chose
 * its original the older way (polish_params.use_original), that choice undone so the cut-out shows.
 */
export function showWrites(
  v: Version,
  details: Row | undefined,
): { items: { shown_asset_id: string | null }; polish?: { use_original: null } } {
  const writes: ReturnType<typeof showWrites> = { items: { shown_asset_id: v.show } };
  if (v.kind === 'cutout' && v.show === null && usesOriginal(details)) {
    writes.polish = { use_original: null };
  }
  return writes;
}

// The user's AI and automation switches (WP-10.52; the user, 2026-11-13: "add settings panel in app to turn any of
// these off at any time"). user_settings.ai_features, a map merged per key (0038): absent or true is on, false is
// off, and `<key>_on_at` records when a switch was turned back on, so the server takes only what is saved since.
// The server honours them (no job, nothing written); the library honours them too, so a switch turned off hides what
// was already written (names, summaries, suggestions) and the note pass stops tidying at once.
import type { Row } from '@saver/extension/sync/merge';

export const AI_FEATURES = [
  'names',
  'note_tags',
  'note_tidy',
  'collection_suggest',
  'kind',
  'reader',
  'smart_spaces',
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];
export type AiFeatures = Readonly<Record<AiFeature, boolean>>;

export const ALL_ON: AiFeatures = Object.freeze(
  Object.fromEntries(AI_FEATURES.map((k) => [k, true])) as Record<AiFeature, boolean>,
);

/** The switches in a user_settings row (all on when there is none). */
export function aiFeaturesOf(settings: Row | null | undefined): AiFeatures {
  const map = settings?.ai_features;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ALL_ON;
  const m = map as Record<string, unknown>;
  return Object.fromEntries(AI_FEATURES.map((k) => [k, m[k] !== false])) as Record<
    AiFeature,
    boolean
  >;
}

/** The map write that turns a switch on or off; on also stamps when, for the server's sweep. */
export function aiFeaturePatch(
  key: AiFeature,
  on: boolean,
  now = new Date(),
): Record<string, unknown> {
  return on ? { [key]: true, [`${key}_on_at`]: now.toISOString() } : { [key]: false };
}

/**
 * The library row's mark that the `kind` switch is off (WP-10.55): the page wears its website card,
 * not its kind's face. A view field only, like `ai_name`: never written, and the stored kind stays.
 */
export const KIND_FACES_OFF = 'kind_faces_off';

export const kindFacesOff = (item: Row): boolean => item[KIND_FACES_OFF] === true;

/** Rows for a library with the `kind` switch off: pages that know their kind are marked. */
export function withoutKindFaces(items: Row[]): Row[] {
  let changed = false;
  const out = items.map((item) => {
    if (item.source_kind == null && item.type !== 'article') return item;
    changed = true;
    return { ...item, [KIND_FACES_OFF]: true };
  });
  return changed ? out : items;
}

// What the in-browser cut-out model left in this browser (WP-10.18, ADR-0014 §5), dropped since the
// cut-out runs hosted (WP-10.63, ADR-0021 §2): the model and ONNX Runtime's chunks (one cache for
// every account, about 130 to 140 MB) and each account's kept masks (the user's photos' masks).
// The queue drops them when it starts in a tab, and Sign Out drops the account's masks.

/** The model's cache (the former core/cutouts/loader.ts CACHE_NAME). */
export const LEGACY_MODEL_CACHE = 'saver-cutout-model-v1';
/** The former core/cutouts/masks.ts MASK_CACHE_PREFIX. */
export const LEGACY_MASK_CACHE_PREFIX = 'saver-cutout-masks-';

export function legacyMaskCache(userId: string): string {
  return `${LEGACY_MASK_CACHE_PREFIX}${userId}`;
}

/** Cache Storage, or null where the browser refuses it (a private window). */
function browserCaches(): CacheStorage | null {
  try {
    return typeof caches === 'undefined' ? null : caches;
  } catch {
    return null;
  }
}

/** Deletes the account's kept masks (Sign Out); best effort. */
export async function deleteLegacyMasks(userId: string): Promise<void> {
  await browserCaches()
    ?.delete(legacyMaskCache(userId))
    .catch(() => false);
}

/** Deletes the model's cache and the account's kept masks; best effort. */
export async function dropLegacyCutoutCaches(userId: string): Promise<void> {
  await browserCaches()
    ?.delete(LEGACY_MODEL_CACHE)
    .catch(() => false);
  await deleteLegacyMasks(userId);
}

// A page cover uploaded from a file (WP-10.35, ADR-0018 §7): which files the cover band and the
// cover picker's Upload tab take. The bytes become a collection_media row (PageEditor.uploadCover),
// never an item.

/** The raster types collection_media.mime allows (migration 0032). */
export const COVER_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
/** The storage limit of one object (supabase/config.toml `file_size_limit`). */
export const MAX_COVER_BYTES = 50 * 2 ** 20;

export interface CoverRefusal {
  name: string;
  reason: 'not_image' | 'too_large';
}

/** Null when the file can be a cover; else why not, with its name. */
export function checkCoverFile(file: {
  name: string;
  type: string;
  size: number;
}): CoverRefusal | null {
  if (!COVER_MIMES.includes(file.type)) return { name: file.name, reason: 'not_image' };
  if (file.size < 1 || file.size > MAX_COVER_BYTES) return { name: file.name, reason: 'too_large' };
  return null;
}

/** The create-only fields and state of a collection_media row, to write it again (Undo). */
export const MEDIA_FIELDS = [
  'collection_id',
  'role',
  'mime',
  'width',
  'height',
  'bytes',
  'sha256',
  'bucket',
  'storage_path',
  'state',
] as const;

export function mediaFields(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of MEDIA_FIELDS) out[k] = row[k] ?? null;
  return out;
}

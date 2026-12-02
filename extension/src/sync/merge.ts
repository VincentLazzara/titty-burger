// Merge rules a client applies locally (docs/dev-plan/02 §7) and the note revision graph.
import { newer } from './hlc';

export type Row = Record<string, unknown> & {
  id: string;
  deleted_at?: string | null;
  field_versions?: Record<string, string>;
};

/** `report` (WP-3.3) changes no local row: the server applies it (05). */
export type Op = 'upsert' | 'delete' | 'restore' | 'purge' | 'report';

export interface Change {
  client_change_id: string;
  entity: string;
  id: string;
  op: Op;
  fields?: Record<string, unknown>;
  versions?: Record<string, string>;
  /** op report: {id, observed_at, kind, fields, status, error, source, lease_token} (02). */
  observation?: Record<string, unknown>;
}

export const MAP_FIELDS = new Set([
  'user_overrides',
  'polish_params',
  'hover_save_sites',
  'attributes',
  'user_flags',
  'block_props',
  'web_prefs',
  'ai_features',
]);
export const DETAIL_ENTITIES = new Set([
  'product_details',
  'auction_details',
  'reading_content',
  'transcripts',
  'item_attributes',
]);
export const CHILD_ENTITIES = [
  'assets',
  'item_collections',
  'item_tags',
  'note_revisions',
  'item_links',
  'reminders',
  'price_observations',
  'research_reports',
  'plan_entries',
  'collection_places',
  ...DETAIL_ENTITIES,
];

/** The item a row belongs to: its own id for items and detail rows, else `item_id`. */
export function itemOf(entity: string, row: Record<string, unknown>): string | null {
  if (entity === 'items' || DETAIL_ENTITIES.has(entity)) return (row.id as string) ?? null;
  return (row.item_id as string | undefined) ?? null;
}

/**
 * Applies one local change to a row with the server's merge rules: per field and per map key
 * last-writer-wins; deleted_at between delete and restore. Returns a new row.
 */
export function overlay(row: Row, change: Change, nowIso: string): Row {
  const out: Row = { ...row };
  const fv: Record<string, string> = { ...(row.field_versions ?? {}) };
  const versions = change.versions ?? {};
  if (change.op === 'upsert') {
    for (const [field, value] of Object.entries(change.fields ?? {})) {
      if (MAP_FIELDS.has(field)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const current: Record<string, unknown> = { ...((row[field] as object | null) ?? {}) };
        for (const [key, kv] of Object.entries(value)) {
          const ver = versions[`${field}.${key}`] ?? versions[field];
          if (newer(ver, fv[`${field}.${key}`])) {
            if (kv === null) delete current[key];
            else current[key] = kv;
            fv[`${field}.${key}`] = ver;
          }
        }
        out[field] = Object.keys(current).length ? current : null;
      } else if (newer(versions[field], fv[field])) {
        out[field] = value;
        fv[field] = versions[field];
      }
    }
  } else if (change.op === 'delete' || change.op === 'restore') {
    const ver = versions.deleted_at;
    if (newer(ver, fv.deleted_at)) {
      out.deleted_at = change.op === 'delete' ? (row.deleted_at ?? nowIso) : null;
      fv.deleted_at = ver;
    }
  }
  out.field_versions = fv;
  return out;
}

/** Revisions that are nobody's parent and in nobody's resolves. */
export function leaves(revisions: Row[]): Row[] {
  const replaced = new Set<string>();
  for (const rev of revisions) {
    if (rev.parent_rev_id) replaced.add(rev.parent_rev_id as string);
    for (const id of (rev.resolves as string[] | null) ?? []) replaced.add(id);
  }
  return revisions.filter((r) => !replaced.has(r.id));
}

/** The displayed leaf: the highest field_versions.body_md, then the higher id. */
export function head(leafRows: Row[]): Row | null {
  let best: Row | null = null;
  let bestKey = '';
  for (const r of leafRows) {
    const ver = r.field_versions?.body_md ?? '';
    if (best === null || ver > bestKey || (ver === bestKey && r.id > best.id)) {
      best = r;
      bestKey = ver;
    }
  }
  return best;
}

/** A purged item as clients keep it: only its tombstone. */
export function tombstone(row: Row, nowIso: string): Row {
  return {
    id: row.id,
    seq: row.seq ?? null,
    deleted_at: row.deleted_at ?? nowIso,
    purged_at: (row.purged_at as string | null | undefined) ?? nowIso,
  };
}

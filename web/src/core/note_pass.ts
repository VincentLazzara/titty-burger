// The note pass in the library (WP-10.47, ADR-0019 amendment; user direction 2026-11-12: "auto tag
// for notes that come in. Tag + suggest location. Also auto formatting"). The server's title job
// answers for a note with tags (written on the item, listed in ai_facts.tags), a suggested
// collection (ai_facts.collection_id) and the note tidied (ai_facts.formatted, made from the body
// whose SHA-256 is ai_facts.formatted_from). This module decides:
// - which tags the note pass added (marked in the tags field): rows whose id is
//   uuidv5(NS_AI_TAG, `<item_id>:<tag_norm>`), the id the server gives them;
// - the collection to suggest: only for a note in no collection, until the user adds or dismisses
//   it (user_overrides.ai_collection = false);
// - when the tidied text is written: as a note revision on top of the one leaf, only while the
//   body is still the one it was made from (so a note being typed is never overwritten), only for a
//   new note (named within FORMAT_WINDOW_MS of its save), once: user_overrides.ai_format is set to
//   formatted_from first (synced, last-writer-wins), so another device that has synced it does not
//   tidy again, and Undo sets it to false. The revision is this device's own (a new id): a pushed
//   revision cannot change, so a shared id would clash between devices. The old text stays in the
//   note's history. Two devices that tidy the same note before either syncs show a conflict of two
//   equal texts, resolved with Keep.
// The tags field marks AI tags by row id, so a tag the user typed back in is theirs.
import type { Account } from '@saver/extension/sync/engine';
import { head, leaves, type Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { uuidV5 } from '@saver/extension/sync/tags';
import { liveQuery } from 'dexie';
import { aiFeaturesOf } from './ai_features';
import { createdMs } from './scope';

/** item_tags.id of a tag the note pass added: uuidv5(NS_AI_TAG, `<item_id>:<tag_norm>`) (0036). */
export const NS_AI_TAG = '3fd5ca42-bd46-42b4-b912-41c4061d0839';
/** A note is tidied only when the pass ran this soon after its save: old notes keep their text. */
export const FORMAT_WINDOW_MS = 7 * 24 * 60 * 60_000;

export interface NoteFacts {
  tags?: string[];
  collection_id?: string;
  formatted?: string;
  formatted_from?: string;
}

const live = (r: Row | null | undefined): r is Row => !!r && r.deleted_at == null;

function factsOf(attrs: Row | null | undefined): NoteFacts | null {
  const f = attrs?.ai_facts;
  return f && typeof f === 'object' && !Array.isArray(f) ? (f as NoteFacts) : null;
}

function override(attrs: Row | null | undefined, key: string): unknown {
  const o = attrs?.user_overrides;
  return o && typeof o === 'object' ? (o as Record<string, unknown>)[key] : undefined;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function aiTagId(itemId: string, tagNorm: string): string {
  return uuidV5(NS_AI_TAG, `${itemId}:${tagNorm}`);
}

/** The tag is the note pass's: every live row of it on the item has the AI tag id. */
export function isAiTag(itemId: string, label: { norm: string; rowIds: string[] }): boolean {
  return label.rowIds.length > 0 && label.rowIds.every((id) => id === aiTagId(itemId, label.norm));
}

/**
 * The collection to suggest for a note, or null: the note is in no collection, the suggestion
 * names a live collection, and the user has not dismissed it.
 */
export function suggestedCollection(
  item: Row,
  attrs: Row | null | undefined,
  memberOf: ReadonlySet<string>,
  collections: ReadonlySet<string>,
): string | null {
  if (item.type !== 'note' || !live(item) || !live(attrs) || memberOf.size) return null;
  if (override(attrs, 'ai_collection') === false) return null;
  const id = factsOf(attrs)?.collection_id;
  return typeof id === 'string' && collections.has(id) ? id : null;
}

/** The note revision that writes the tidied text, or null when it must not be written now. */
export async function formatPlan(
  account: Pick<Account, 'deviceId'>,
  item: Row | null | undefined,
  attrs: Row | null | undefined,
  revisions: Row[],
): Promise<{ id: string; from: string; fields: Record<string, unknown> } | null> {
  if (!live(item) || item.type !== 'note' || !live(attrs)) return null;
  const f = factsOf(attrs);
  if (typeof f?.formatted !== 'string' || !f.formatted.trim()) return null;
  if (typeof f.formatted_from !== 'string' || !f.formatted_from) return null;
  const done = override(attrs, 'ai_format');
  if (done === false || done === f.formatted_from) return null;
  const named = Date.parse(String(attrs.ai_named_at ?? ''));
  if (!Number.isFinite(named) || named - createdMs(item) > FORMAT_WINDOW_MS) return null;
  const tips = leaves(revisions.filter(live));
  if (tips.length !== 1) return null;
  const leaf = tips[0];
  const body = leaf.body_md;
  if (typeof body !== 'string' || body === f.formatted) return null;
  if ((await sha256Hex(body)) !== f.formatted_from) return null;
  return {
    id: uuid7(),
    from: f.formatted_from,
    fields: {
      item_id: item.id,
      parent_rev_id: leaf.id,
      resolves: [],
      device_id: account.deviceId,
      body_md: f.formatted,
    },
  };
}

/**
 * While the note shows exactly the tidied text the pass wrote: the text it was made from, for
 * Undo. Once the user types on, there is nothing to undo (their words would be lost).
 */
export function tidiedFrom(
  item: Row,
  attrs: Row | null | undefined,
  revisions: Row[],
): string | null {
  const f = factsOf(attrs);
  if (item.type !== 'note' || typeof f?.formatted_from !== 'string') return null;
  if (override(attrs, 'ai_format') !== f.formatted_from) return null;
  const tip = head(leaves(revisions.filter(live)));
  if (!tip || tip.body_md !== f.formatted) return null;
  const parent = revisions.find((r) => r.id === tip.parent_rev_id);
  return typeof parent?.body_md === 'string' ? parent.body_md : null;
}

/**
 * Writes tidied notes as they arrive, in the tab that holds the library lock (SignedIn mounts it
 * there only), whenever an item_attributes row changes. A tidy this tab has dealt with is not
 * looked at again. Returns the stop function.
 */
export function runNotePass(account: Account): () => void {
  let running = false;
  let again = false;
  const seen = new Set<string>();
  const pass = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        // Tidy turned off (WP-10.52): nothing is written, whatever the server answered before.
        const settings = (await account.store.db.rows.get(['user_settings', account.userId]))?.data;
        if (!aiFeaturesOf(settings).note_tidy) continue;
        const rows = await account.store.db.rows
          .where('entity')
          .equals('item_attributes')
          .toArray();
        for (const { data: attrs } of rows) {
          const f = factsOf(attrs);
          if (typeof f?.formatted !== 'string') continue;
          const key = `${attrs.id}:${f.formatted_from}:${String(override(attrs, 'ai_format'))}`;
          if (seen.has(key)) continue;
          const item = (await account.store.db.rows.get(['items', attrs.id]))?.data ?? null;
          if (item?.type !== 'note') continue;
          const plan = await formatPlan(account, item, attrs, await account.revisions(item.id));
          if (plan) {
            await account.write('item_attributes', item.id, {
              user_overrides: { ai_format: plan.from },
            });
            await account.write('note_revisions', plan.id, plan.fields);
          } else {
            seen.add(key);
          }
        }
      } while (again);
    } catch {
      // A failed pass leaves the note as it is; the next change tries again.
    } finally {
      running = false;
    }
  };
  // Any write to an item_attributes row (a new tidy, an override) runs the pass again.
  const sub = liveQuery(() =>
    account.store.db.rows.where('entity').equals('item_attributes').toArray(),
  ).subscribe({ next: () => void pass(), error: () => undefined });
  return () => sub.unsubscribe();
}

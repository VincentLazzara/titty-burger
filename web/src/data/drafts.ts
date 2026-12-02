// The capture bar's note draft (LIB-12, R-51, agent brief "Save first, in two tiers"): typing
// starts a draft in this browser at once; Ctrl/⌘-Return saves it as a note; an unfinished draft
// comes back after a reload. Home and each collection keep their own draft. Drafts never sync.
//
// As the page goes (a reload, a closed tab), the draft is also kept in localStorage at once
// (rescue): Firefox drops an IndexedDB write started on pagehide (AU-11, round 2 probe), and the
// next load takes the rescued draft back into the drafts table, unless the table's is newer.
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Organizer } from '@/core/organize';
import { prefsDatabaseName, type WebLocalDB } from '@/prefs/db';

export const QUICK_NOTE_KEY = 'quick-note';
const RESCUE = 'saver:draft-rescue:';

/** The draft of Home (null) or of a collection's bar. */
export function draftKey(collectionId: string | null): string {
  return collectionId ? `${QUICK_NOTE_KEY}:${collectionId}` : QUICK_NOTE_KEY;
}

export interface Draft {
  id: string;
  text: string;
}

const isId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);

// When a keep or a rescue was written: the time, but always after the last one this tab wrote. A
// keep and the rescue after it can fall in one millisecond, and the older one won that tie (review:
// draft_rescue failed 3 runs in 8). Between tabs a tie still goes to the table.
let last = 0;
const stamp = () => (last = Math.max(Date.now(), last + 1));

/** Sign Out forgets the account's rescued drafts with its local database (data/forget.ts). */
export function forgetRescuedDrafts(userId: string): void {
  try {
    const prefix = `${RESCUE}${prefsDatabaseName(userId)}:`;
    for (const k of Object.keys(localStorage)) if (k.startsWith(prefix)) localStorage.removeItem(k);
  } catch {
    // No storage here: nothing was rescued.
  }
}

export class QuickNoteDraft {
  constructor(
    private readonly local: WebLocalDB,
    private readonly organize: Organizer,
    private readonly key: string = QUICK_NOTE_KEY,
  ) {}

  private get rescueKey(): string {
    return `${RESCUE}${this.local.name}:${this.key}`;
  }

  /** The draft rescued as a page went, with when; null when there is none (or no storage). */
  private rescued(): (Draft & { at: number }) | null {
    try {
      const raw = localStorage.getItem(this.rescueKey);
      const r = raw ? (JSON.parse(raw) as Partial<Draft & { at: number }>) : null;
      return r && isId(r.id) && typeof r.text === 'string' && typeof r.at === 'number'
        ? { id: r.id, text: r.text, at: r.at }
        : null;
    } catch {
      return null;
    }
  }

  private dropRescue(): void {
    try {
      localStorage.removeItem(this.rescueKey);
    } catch {
      // No storage: nothing to drop.
    }
  }

  /**
   * Keeps the draft at once, as the page goes (pagehide): an IndexedDB write started then is
   * dropped by Firefox, a localStorage one is not. An empty text is kept too: the field was
   * cleared, and the older draft in the table must not come back.
   */
  rescue(draft: Draft): void {
    try {
      localStorage.setItem(
        this.rescueKey,
        JSON.stringify({ id: draft.id, text: draft.text, at: stamp() }),
      );
    } catch {
      // Storage full or blocked: the IndexedDB keep is still tried.
    }
  }

  /** The unfinished draft, if there is one: a rescued one when it is newer than the table's. */
  async load(): Promise<Draft | null> {
    const rec = await this.local.drafts.get(this.key);
    const rescued = this.rescued();
    if (rescued && rescued.at > (rec?.updatedAt ?? 0)) {
      const draft = { id: rescued.id, text: rescued.text };
      await this.keep(draft);
      return draft.text.trim() ? draft : null;
    }
    if (rescued) this.dropRescue();
    if (!rec || !rec.text) return null;
    const [id, ...rest] = rec.text.split('\n');
    return isId(id) ? { id, text: rest.join('\n') } : null;
  }

  /** Keeps what was typed; an empty text clears the draft. A rescue older than this goes. */
  async keep(draft: Draft): Promise<void> {
    if (!draft.text.trim()) await this.local.drafts.delete(this.key);
    else
      await this.local.drafts.put({
        key: this.key,
        text: `${draft.id}\n${draft.text}`,
        updatedAt: stamp(),
      });
    this.dropRescue();
  }

  /**
   * Saves the draft as a note, then clears it. Returns the note's id. `collectionId` files it
   * there (null: in no collection); without it, the remembered collection (LIB-12).
   *
   * The note gets its id now, not when the draft began (AU-8): until the server answers, an item
   * goes by its id's time (core/scope.ts createdMs), and a draft begun when the bar mounted, hours
   * before, sorted hours down the feed. The draft is kept under the new id first, so a retry
   * writes the same note; a draft whose note is already stored keeps its id (a second Save only
   * changes the body). Once the note is committed, a draft left behind only reopens as text.
   */
  async save(draft: Draft, collectionId?: string | null): Promise<string | null> {
    const body = draft.text.trim();
    if (!body) return null;
    const stored = await this.organize.account.store.row('items', draft.id);
    const id = stored ? draft.id : uuid7();
    if (id !== draft.id) await this.keep({ id, text: draft.text });
    await this.organize.saveNoteDraft(id, body, collectionId);
    this.dropRescue();
    await this.local.drafts.delete(this.key).catch(() => undefined);
    return id;
  }

  static fresh(): Draft {
    return { id: uuid7(), text: '' };
  }
}

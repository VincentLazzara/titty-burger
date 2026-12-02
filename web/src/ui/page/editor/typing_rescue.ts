// Typing kept as the page goes (round 2 review, 2026-11-29). A page line saves 400 ms after the
// last key (RichText), a note and its title 450 ms after (NoteSaver), and Firefox drops an
// IndexedDB write started as the page goes (a reload, a closed tab), so the last words typed were
// lost, on screen and on the server. As the page goes, every editor's typing that is not stored
// yet is kept in localStorage at once, with the drafts' own helper (data/drafts.ts rescue, as the
// capture bar and the board do), each edit with the text it was typed on (`from`). The next load
// takes it back after one sync, so the server's edits from elsewhere are here, and only where
// nothing newer was stored since:
// - a line or a title still holding what the typing was typed on takes the typing; one changed
//   since (another device) keeps that change;
// - a note still holding it takes the typing as its next version; a note changed since gets the
//   typing as a second version beside the newer one, to keep one or combine (never dropped).
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import { head, leaves, type Row } from '@saver/extension/sync/merge';
import type { Organizer } from '@/core/organize';
import { propsObject } from '@/core/page/style';
import { QuickNoteDraft } from '@/data/drafts';
import type { WebLocalDB } from '@/prefs/db';
import { sameDoc } from './extensions';

/** One editor's typing not stored yet, with what it was typed on (newest last). */
export type TypingEdit =
  | { kind: 'text'; block: string; doc: unknown; from: unknown[] }
  | { kind: 'note'; item: string; md: string; from: string[] }
  | { kind: 'title'; item: string; title: string; from: string[] };

/**
 * What became of a kept edit on the next load: written; already stored after all; left, as it was
 * changed elsewhere since; written beside that change as a second version; or left, as its line
 * or note is gone.
 */
export type TakenBack = 'write' | 'stored' | 'changed' | 'conflict' | 'gone';

export interface TypingDeps {
  account: Account;
  local: WebLocalDB;
  organize: Organizer;
  sync: { sync(): Promise<unknown> };
}

/** The drafts table's key (and the rescue's) for the typing kept as a page went. */
const KEY = 'typing';

/** The open editors, each asked as the page goes. */
const editors = new Set<{ get(): TypingEdit | null }>();
/** What a load took back and has not stored yet: kept again if the page goes meanwhile. */
let waiting: TypingEdit[] = [];

const target = (e: TypingEdit) => (e.kind === 'text' ? `text:${e.block}` : `${e.kind}:${e.item}`);

/** An editor's typing, asked as the page goes (null: nothing waiting). Returns its unwatch. */
export function watchTyping(get: () => TypingEdit | null): () => void {
  const entry = { get };
  editors.add(entry);
  return () => void editors.delete(entry);
}

/** Every open editor's typing not stored yet, and what a load took back and has not stored. */
export function unsavedTyping(): TypingEdit[] {
  const out: TypingEdit[] = [];
  for (const { get } of editors) {
    try {
      const edit = get();
      if (edit) out.push(edit);
    } catch {
      // An editor torn down as the page goes: nothing of its own to keep.
    }
  }
  const typed = new Set(out.map(target));
  return [...out, ...waiting.filter((w) => !typed.has(target(w)))];
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);

function isEdit(v: unknown): v is TypingEdit {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  switch (e.kind) {
    case 'text':
      return isText(e.block) && 'doc' in e && Array.isArray(e.from);
    case 'note':
      return isText(e.item) && isText(e.md) && isTexts(e.from);
    case 'title':
      return isText(e.item) && isText(e.title) && isTexts(e.from);
    default:
      return false;
  }
}

/** The edits of a kept rescue; none when it is not one. */
export function readTyping(text: string): TypingEdit[] {
  try {
    const kept = JSON.parse(text) as { edits?: unknown } | null;
    return kept && Array.isArray(kept.edits) ? kept.edits.filter(isEdit) : [];
  } catch {
    return [];
  }
}

/**
 * Keeps the editors' typing as the page goes (`pagehide` on `target`), and takes back what was
 * kept as it last went (`ready`). Stopped, it keeps nothing more and stores nothing it took back.
 */
export function keepTyping(
  deps: TypingDeps,
  on: EventTarget = window,
): { ready: Promise<void>; stop(): void } {
  const drafts = new QuickNoteDraft(deps.local, deps.organize, KEY);
  let stopped = false;
  const onHide = () => {
    const edits = unsavedTyping();
    if (edits.length) drafts.rescue({ id: uuid7(), text: JSON.stringify({ edits }) });
  };
  on.addEventListener('pagehide', onHide);
  const ready = takeBack(deps, drafts, () => stopped).then(
    () => undefined,
    () => undefined,
  );
  return {
    ready,
    stop: () => {
      stopped = true;
      on.removeEventListener('pagehide', onHide);
    },
  };
}

/** Takes back what was kept as the page last went (keepTyping does this as it starts). */
export function takeBackTyping(deps: TypingDeps): Promise<TakenBack[]> {
  return takeBack(deps, new QuickNoteDraft(deps.local, deps.organize, KEY), () => false);
}

async function takeBack(
  deps: TypingDeps,
  drafts: QuickNoteDraft,
  stopped: () => boolean,
): Promise<TakenBack[]> {
  const kept = await drafts.load().catch(() => null);
  if (!kept) return [];
  const edits = readTyping(kept.text);
  const forget = () => drafts.keep({ id: kept.id, text: '' });
  if (!edits.length) {
    await forget();
    return [];
  }
  waiting = [...waiting.filter((w) => !edits.some((e) => target(e) === target(w))), ...edits];
  const done = () => void (waiting = waiting.filter((w) => !edits.includes(w)));
  try {
    // The server's edits from elsewhere first (offline: the rows here decide).
    await deps.sync.sync().catch(() => undefined);
    if (stopped()) return [];
    const out: TakenBack[] = [];
    for (const edit of edits) out.push(await takeBackOne(deps.account, edit));
    if (stopped()) return out;
    await forget();
    return out;
  } finally {
    done();
  }
}

async function takeBackOne(account: Account, edit: TypingEdit): Promise<TakenBack> {
  switch (edit.kind) {
    case 'text': {
      const row = await account.store.row('page_blocks', edit.block);
      if (!row || row.deleted_at != null) return 'gone';
      const doc = propsObject(row.block_props).doc;
      if (sameDoc(doc, edit.doc)) return 'stored';
      if (!edit.from.some((f) => sameDoc(f, doc))) return 'changed';
      // One key of the props (a map write): the line's style and the rest stay as they are.
      await account.write('page_blocks', edit.block, { block_props: { doc: edit.doc } });
      return 'write';
    }
    case 'title': {
      const row = await account.store.row('items', edit.item);
      if (!row || row.deleted_at != null) return 'gone';
      const now = String(row.title ?? '').trim();
      const typed = edit.title.trim();
      if (now === typed) return 'stored';
      if (!edit.from.some((f) => f.trim() === now)) return 'changed';
      await account.write('items', edit.item, { title: typed || null });
      return 'write';
    }
    case 'note': {
      const row = await account.store.row('items', edit.item);
      if (!row || row.deleted_at != null) return 'gone';
      const revs = await account.revisions(edit.item);
      const tips = leaves(revs);
      if (tips.some((r) => r.body_md === edit.md)) return 'stored';
      const shown = String((head(tips) ?? row).body_md ?? '');
      if (!tips.length && shown === edit.md) return 'stored';
      if (edit.from.includes(shown)) {
        await account.editNote(edit.item, edit.md);
        return 'write';
      }
      // Changed elsewhere since: the typing becomes a second version beside the newer one, grown
      // from the text it was typed on, and the note shows both to keep one or combine them.
      await account.write('note_revisions', uuid7(), {
        item_id: edit.item,
        parent_rev_id: typedOn(revs, edit.from)?.id ?? null,
        resolves: [],
        device_id: account.deviceId,
        body_md: edit.md,
      });
      return 'conflict';
    }
  }
}

/** The newest revision holding the newest text the typing was typed on. */
function typedOn(revs: Row[], from: readonly string[]): Row | null {
  for (let i = from.length - 1; i >= 0; i -= 1) {
    const found = revs.filter((r) => r.body_md === from[i]);
    if (found.length) return found.reduce((a, b) => (String(b.id) > String(a.id) ? b : a));
  }
  return null;
}

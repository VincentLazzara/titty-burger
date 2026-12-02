// The note pass in the item overlay (WP-10.47): the collection it suggests for a note in none, as
// the accent chip "Add to {name}?" in the details column's chip row (it files it; × dismisses it
// for good: user_overrides.ai_collection = false), and, while the note shows the text the pass
// tidied, a line under the note sheet with Undo, which brings the old text back as a new revision and
// turns tidying off for this note (user_overrides.ai_format = false).
import type { Row } from '@saver/extension/sync/merge';
import { Sparkles, Undo2, X } from 'lucide-react';
import { suggestedCollection, tidiedFrom } from '@/core/note_pass';
import { useLive } from '@/data/live';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { act } from './errors';

/** The item's item_attributes row, live. */
export function useItemAttributes(itemId: string): Row | null {
  const { account } = useApp();
  return useLive(
    async () => (await account.store.db.rows.get(['item_attributes', itemId]))?.data ?? null,
    [account, itemId],
    null as Row | null,
  );
}

export function SuggestedCollection({ item }: { item: Row }) {
  const { account, library, organize, notify } = useApp();
  const attrs = useItemAttributes(item.id);
  const member = library.index.memberships.get(item.id) ?? new Set<string>();
  const byId = new Map(library.index.collections.map((c) => [c.id, c]));
  const id = suggestedCollection(item, attrs, member, new Set(byId.keys()));
  const collection = id ? byId.get(id) : undefined;
  if (!collection || item.deleted_at != null) return null;
  const name = collection.name as string;
  // An accent-outlined chip in the details column's chip row: "✦ Add to {name}?" files it, ×
  // dismisses the suggestion for good.
  return (
    <span
      data-chip="suggested"
      className="inline-flex h-7 items-center rounded-full border border-accent/40 text-[12.5px] font-medium text-[color-mix(in_oklab,var(--accent)_72%,var(--ink))]"
    >
      <button
        type="button"
        aria-label={t('chips.suggestLabel', { name })}
        className="pressable inline-flex h-full items-center gap-1.5 rounded-full pr-1.5 pl-[11px] hover:bg-accent/8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        onClick={() =>
          void act(
            notify,
            () => organize.updateCollections(item.id, [collection.id], []),
            t('collections.added', { name }),
          )
        }
      >
        <Sparkles aria-hidden className="size-3" fill="currentColor" strokeWidth={0} />
        {t('chips.suggest', { name })}
      </button>
      <button
        type="button"
        aria-label={t('notePass.dismiss', { name })}
        onClick={() =>
          void act(notify, () =>
            account.write('item_attributes', item.id, {
              user_overrides: { ai_collection: false },
            }),
          )
        }
        className="mr-1 grid size-5 place-items-center rounded-full opacity-70 hover:bg-accent/10 hover:opacity-100"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

export function TidiedNote({ item, revisions }: { item: Row; revisions: Row[] }) {
  const { account, notify } = useApp();
  const attrs = useItemAttributes(item.id);
  const original = tidiedFrom(item, attrs, revisions);
  if (original === null || item.deleted_at != null) return null;
  const undo = () =>
    act(
      notify,
      async () => {
        await account.write('item_attributes', item.id, { user_overrides: { ai_format: false } });
        await account.editNote(item.id, original);
      },
      t('notePass.undone'),
    );
  return (
    <p className="nb-tidied" data-note-tidied="">
      <Sparkles aria-hidden className="ai-name__icon" />
      <span className="ai-name__label">{t('notePass.tidied')}</span>
      <Button variant="ghost" size="sm" className="ai-name__action" onClick={() => void undo()}>
        <Undo2 />
        {t('notePass.undo')}
      </Button>
    </p>
  );
}

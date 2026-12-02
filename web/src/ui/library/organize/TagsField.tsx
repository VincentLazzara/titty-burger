// Tags of one item (LIB-03), as chips in the details column's one row (ItemChips): each shows
// whether the user, a rule or the note pass added it, with remove; the dashed "+ Tag" chip opens
// the input, which suggests names already in the library. Enter or a comma adds; Escape, or
// leaving it empty, closes it. Adding and removing go on the library's undo stack (audit AU-4):
// ⌘Z undoes them, from the emptied field too (data-library-undo, ../undo.ts).
import type { Row } from '@saver/extension/sync/merge';
import { tagNorm } from '@saver/extension/sync/tags';
import { Plus, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { inkFor } from '@/lib/hue';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { isAiTag } from '@/core/note_pass';
import { cn } from '@/lib/cn';
import { offerUndo, tagHolds } from '../undo';
import { act } from './errors';

/** The dashed chip that adds a tag or a collection (ItemChips). */
export const ADD_CHIP =
  'pressable inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-ink/20 px-[11px] text-[12.5px] font-medium text-muted transition-colors hover:border-ink/35 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-3.5';

/** The item's tags as chips. */
export function TagChips({ item }: { item: Row }) {
  const { library, organize, notify } = useApp();
  const labels = library.index.labels(item.id);
  const rules = new Map(library.rules.map((r) => [r.id, r]));
  // Tags the note pass added (WP-10.47, by row id) are marked like rule tags.
  const byPass = new Set(labels.filter((l) => isAiTag(item.id, l)).map((l) => l.norm));
  const readOnly = item.deleted_at != null;
  return labels.map((l) => {
    const rule = l.ruleId ? rules.get(l.ruleId) : undefined;
    return (
      <span
        key={l.norm}
        data-chip="tag"
        className={cn(
          'inline-flex h-7 items-center gap-1 rounded-full border text-[12.5px]',
          readOnly ? 'px-2.5' : 'pr-1 pl-2.5',
        )}
        style={{
          borderColor: `color-mix(in srgb, ${inkFor(l.norm)} 55%, transparent)`,
          color: `color-mix(in srgb, ${inkFor(l.norm)} 80%, var(--ink))`,
        }}
        title={
          byPass.has(l.norm) && !l.addedByRule
            ? t('tags.aiBadge')
            : l.addedByRule
              ? t('tags.byRule', {
                  rule: rule ? `${rule.match_kind as string}: ${rule.match_value as string}` : '',
                })
              : undefined
        }
      >
        {l.addedByRule && (
          <Sparkles className="size-3 text-muted" aria-label={t('tags.ruleBadge')} />
        )}
        {!l.addedByRule && byPass.has(l.norm) && (
          <Sparkles className="size-3 text-muted" aria-label={t('tags.aiBadge')} />
        )}
        {l.display}
        {!readOnly && (
          <button
            type="button"
            onClick={() =>
              void act(notify, () => organize.updateTags([item.id], [], [l.norm])).then(
                (ok) =>
                  ok &&
                  offerUndo(notify, {
                    message: t('tags.removed', { tag: l.display }),
                    quiet: true,
                    undo: () => organize.updateTags([item.id], [l.display], []),
                    redo: () => organize.updateTags([item.id], [], [l.norm]),
                    stillDone: tagHolds(item.id, l.norm, false, tagNorm),
                    stillUndone: tagHolds(item.id, l.norm, true, tagNorm),
                  }),
              )
            }
            aria-label={t('tags.remove', { tag: l.display })}
            className="grid size-5 place-items-center rounded-full opacity-60 hover:bg-ink/8 hover:opacity-100"
          >
            <X className="size-3" />
          </button>
        )}
      </span>
    );
  });
}

/** "+ Tag": a dashed chip that becomes the tag input, with the library's names as suggestions. */
export function TagAdder({ item }: { item: Row }) {
  const { library, organize, notify } = useApp();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const reopen = useRef(false);
  const labels = library.index.labels(item.id);
  const names = library.index.tagNames();
  const suggestions = useMemo(() => {
    const q = tagNorm(text);
    if (!q) return [];
    const have = new Set(labels.map((l) => l.norm));
    return names.filter((n) => n.norm.startsWith(q) && !have.has(n.norm)).slice(0, 6);
  }, [text, names, labels]);
  useEffect(() => {
    if (open) input.current?.focus();
    else if (reopen.current) chip.current?.focus();
    reopen.current = false;
  }, [open]);
  useEffect(() => {
    setOpen(false);
    setText('');
  }, [item.id]);

  const add = async (tag: string) => {
    const norm = tagNorm(tag);
    if (!norm) return;
    // A tag the item had already: nothing to undo.
    const fresh = !labels.some((l) => l.norm === norm);
    setText('');
    input.current?.focus();
    const ok = await act(notify, () => organize.updateTags([item.id], [tag], []));
    if (ok && fresh)
      offerUndo(notify, {
        message: t('tags.added', { tag: tag.trim() }),
        quiet: true,
        undo: () => organize.updateTags([item.id], [], [norm]),
        redo: () => organize.updateTags([item.id], [tag], []),
        stillDone: tagHolds(item.id, norm, true, tagNorm),
        stillUndone: tagHolds(item.id, norm, false, tagNorm),
      });
  };
  const close = (focusChip: boolean) => {
    reopen.current = focusChip;
    setText('');
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      void add(text);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  if (item.deleted_at != null) return null;
  if (!open) {
    return (
      <button
        ref={chip}
        type="button"
        className={ADD_CHIP}
        aria-label={t('chips.addTagLabel')}
        data-add-chip="tag"
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden strokeWidth={2} />
        {t('chips.addTag')}
      </button>
    );
  }
  return (
    <>
      <input
        ref={input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onBlur={(e) => {
          // Leaving it for one of its suggestions keeps it open; leaving it empty closes it.
          if ((e.relatedTarget as HTMLElement | null)?.closest('[data-tag-suggestion]')) return;
          if (!text.trim()) close(false);
        }}
        placeholder={t('tags.add')}
        aria-label={t('tags.add')}
        data-tag-input
        data-library-undo
        className="h-7 w-[130px] rounded-full border border-dashed border-ink/30 bg-transparent px-[11px] text-[12.5px] outline-none placeholder:text-muted focus:border-ink/45"
      />
      {suggestions.map((s) => (
        <button
          key={s.norm}
          type="button"
          data-tag-suggestion=""
          onClick={() => void add(s.display)}
          className="h-6 rounded-full bg-ink/5 px-2.5 text-[12px] text-muted hover:bg-ink/9 hover:text-ink"
        >
          {s.display}
        </button>
      ))}
    </>
  );
}

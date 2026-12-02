// The AI name in the item overlay (WP-10.38, ADR-0019), under the title (Direction A): one quiet
// line, "✦ Named from the picture" (an image or snip) or "✦ AI-named", with the text buttons Undo
// and Rename, and the facts moved out of the old title as one muted paragraph in the description
// slot (aiFactsText); the title as saved is in the column's Info (aiOriginal). Undo writes the
// user's own override (user_overrides.ai_title = false) and the saved title shows again, with the
// AI name offered back.
// Rename writes items.title: a title the user typed always wins. The AI never writes either
// (TEST-22); this is the user's action.
import type { Row } from '@saver/extension/sync/merge';
import { Check, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { aiNameOffered, aiNameOn, type AiFacts } from '@/core/ai_title';
import { personTitle } from '@/core/text';
import { useLive } from '@/data/live';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { act } from './organize/errors';

/** The facts of an AI name, in a fixed order. */
export function factChips(facts: AiFacts | null): string[] {
  if (!facts) return [];
  const out: string[] = [];
  if (facts.dimensions) out.push(facts.dimensions);
  if (typeof facts.count === 'number' && facts.count > 1) {
    out.push(t('aiName.count', { count: facts.count }));
  }
  if (facts.brand) out.push(facts.brand);
  for (const m of facts.materials ?? []) out.push(m);
  for (const d of facts.details ?? []) out.push(d);
  return out;
}

/** The AI name's facts as one line of text for the description slot, or null. */
export function aiFactsText(item: Row): string | null {
  const name = aiNameOn(item);
  if (!name) return null;
  const parts = factChips(name.facts);
  const summary = typeof name.facts?.summary === 'string' ? name.facts.summary.trim() : '';
  if (summary) parts.unshift(summary);
  return parts.length ? parts.join(' · ') : null;
}

/** The title as it was saved, under an AI name, as a person reads it; null when it had none. */
export function aiOriginal(item: Row): string | null {
  const original = aiNameOn(item)?.original?.trim();
  return original ? (personTitle(original) ?? original) : null;
}

/** Items named from what they show. */
const PICTURES = new Set(['image', 'snip']);

export function AiNameLine({ item }: { item: Row }) {
  const { account, notify } = useApp();
  const name = aiNameOn(item);
  const attrs = useLive(
    async () => (await account.store.db.rows.get(['item_attributes', item.id]))?.data ?? null,
    [account, item.id],
    null as Row | null,
  );
  const offered = name ? null : aiNameOffered(item, attrs);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  useEffect(() => setEditing(false), [item.id]);

  if (!name && !offered) return null;

  const setOverride = (value: false | null) =>
    act(notify, () =>
      account.write('item_attributes', item.id, { user_overrides: { ai_title: value } }),
    );
  const save = async () => {
    const value = draft.trim();
    if (!value || value === name?.title) {
      setEditing(false);
      return;
    }
    if (
      await act(notify, () => account.write('items', item.id, { title: value }), t('aiName.saved'))
    ) {
      setEditing(false);
    }
  };

  if (!name) {
    return (
      <p className="ai-name ai-name--offer">
        <Sparkles aria-hidden className="ai-name__icon" />
        <span className="ai-name__label">{t('aiName.offer', { title: offered! })}</span>
        <button type="button" className="ai-name__text" onClick={() => void setOverride(null)}>
          {t('aiName.use')}
        </button>
      </p>
    );
  }

  if (editing) {
    return (
      <form
        className="ai-name__edit"
        data-testid="ai-name"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          ref={input}
          className="ai-name__input"
          value={draft}
          maxLength={200}
          aria-label={t('aiName.editLabel')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setEditing(false);
            }
          }}
        />
        <Button type="submit" variant="ghost" size="sm" aria-label={t('aiName.save')}>
          <Check aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t('aiName.cancel')}
          onClick={() => setEditing(false)}
        >
          <X aria-hidden />
        </Button>
      </form>
    );
  }
  return (
    <p className="ai-name" data-testid="ai-name">
      <span className="ai-name__mark">
        <Sparkles aria-hidden className="ai-name__icon" fill="currentColor" strokeWidth={0} />
        {PICTURES.has(item.type as string) ? t('aiName.markPicture') : t('aiName.mark')}
      </span>
      <button type="button" className="ai-name__text" onClick={() => void setOverride(false)}>
        {t('aiName.undo')}
      </button>
      <button
        type="button"
        className="ai-name__text"
        onClick={() => {
          setDraft(name.title);
          setEditing(true);
        }}
      >
        {t('aiName.rename')}
      </button>
    </p>
  );
}

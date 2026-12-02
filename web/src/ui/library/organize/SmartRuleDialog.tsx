// Make smart / Edit rule (WP-10.55; the user, 2026-11-13: "smart spaces (rule-based auto-sorting
// collections, sentence to rule via the model)", "we want it to work right and smooth and help us
// rather than be useless or cause more work undoing it"). A collection's rule as condition chips the
// user changes by hand: a field each, its values, "is" or "is not", and whether all or any must hold.
// While the smart_spaces switch is on, a sentence can be sent to assistant-rule first; its reply only
// fills the chips (with its summary, and what it could not use said plainly), and nothing is written
// until Save. Removing the rule makes the collection ordinary again; the items added by hand stay.
import type { Row } from '@saver/extension/sync/merge';
import { LoaderCircle, Plus, Sparkles, X } from 'lucide-react';
import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { askContext, askRule, type AskDeps, type AskError } from '@/core/smart_ask';
import {
  addableFields,
  blankEditorCondition,
  draftRule,
  editorEmpty,
  editorField,
  fromEditor,
  MAX_CONDITIONS,
  MAX_DAYS,
  MAX_TEXT,
  PICK_TYPES,
  RULE_KINDS,
  ruleOf,
  ruleSite,
  ruleTag,
  toEditor,
  withEntry,
  type Condition,
  type EditorCondition,
  type EditorField,
  type PickCondition,
  type SmartRule,
} from '@/core/smart_rule';
import { browserRuleAsker } from '@/data/smart_ask';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Input } from '@/ui/kit/controls';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { Segmented } from '@/ui/kit/segmented';
import { AssetImage, cardAsset } from '@/ui/library/media';
import { organizeMessage } from './errors';
import { offerUndo } from '../undo';
import { ruleSummary, valueLabel } from './smart_summary';

/** A condition being edited, with a key of its own so a removal never moves another's typing. */
type Draft = { key: number; c: EditorCondition };

/** How many matches the footer shows as small pictures. */
const THUMBS = 4;

type Ask =
  | { state: 'busy' }
  /** `summary`: the suggested rule in the editor's words (smart_summary), not the model's. */
  | { state: 'ok'; summary: string; unmatched: string[] }
  | { state: 'error'; error: AskError; unmatched: string[] };

/** Saves a rule, or removes it with Undo; false when the write failed (it is shown). */
export async function saveRule(
  organize: { setCollectionRule(id: string, rule: SmartRule | null): Promise<void> },
  notify: ReturnType<typeof useApp>['notify'],
  collection: Row,
  rule: SmartRule | null,
): Promise<boolean> {
  const name = String(collection.name ?? '');
  const before = ruleOf(collection);
  try {
    await organize.setCollectionRule(collection.id, rule);
  } catch (e) {
    notify(organizeMessage(e), 'error');
    return false;
  }
  if (rule) {
    notify(before ? t('smart.updated') : t('smart.saved', { name }));
    return true;
  }
  // Undo, in the toast and on ⌘Z (the library's undo stack, audit AU-4).
  offerUndo(notify, {
    message: t('smart.removed', { name }),
    key: `rule:${collection.id}`,
    label: t('smart.undo'),
    undo: () => organize.setCollectionRule(collection.id, before),
    redo: () => organize.setCollectionRule(collection.id, null),
  });
  return true;
}

export function SmartRuleDialog({
  open,
  onOpenChange,
  collection,
  asker,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  collection: Row;
  /** How the sentence reaches assistant-rule (a test's; the browser's when not given). */
  asker?: () => AskDeps;
}) {
  const { library, organize, notify, account } = useApp();
  const { index } = library;
  const saved = ruleOf(collection);
  const name = String(collection.name ?? '');
  const [match, setMatch] = useState<'all' | 'any'>('all');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const nextKey = useRef(0);
  const keyed = (cs: readonly EditorCondition[]): Draft[] =>
    cs.map((c) => ({ key: nextKey.current++, c: { ...c } }));
  const editing = drafts.map((d) => d.c);
  const when = fromEditor(editing);
  const [sentence, setSentence] = useState('');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [saving, setSaving] = useState(false);
  const sentenceOn = library.ai?.smart_spaces !== false;
  const sentenceId = useId();
  const names = (id: string) => {
    const c = index.collectionById.get(id) ?? index.collectionById.get(id.toLowerCase());
    return c ? String(c.name ?? '') : null;
  };

  useEffect(() => {
    if (!open) return;
    setMatch(saved?.match ?? 'all');
    setDrafts(keyed(toEditor(saved?.when ?? [])));
    setSentence('');
    setAsk(null);
    // Only on opening: a sync while the dialog is open does not throw away the user's edits.
  }, [open]);

  const rule = draftRule(match, when);
  const incomplete = editing.some(editorEmpty);
  // draftRule gives a new object every render: the matches are keyed on the rule's text, and
  // deferred, so typing in any field never waits for the library to be read again.
  const ruleKey = useDeferredValue(rule ? JSON.stringify(rule) : null);
  const matches = useMemo(
    () => (ruleKey ? index.matchesFor(JSON.parse(ruleKey) as SmartRule) : null),
    [index, ruleKey],
  );
  const count = incomplete ? null : (matches?.length ?? null);

  const suggest = async (e: FormEvent) => {
    e.preventDefault();
    if (!sentence.trim() || ask?.state === 'busy') return;
    setAsk({ state: 'busy' });
    const deps = asker ? asker() : browserRuleAsker(account);
    const reply = await askRule(deps, { sentence, ...askContext(index, collection.id) });
    if (reply.ok) {
      setMatch(reply.rule.match);
      setDrafts(keyed(toEditor(reply.rule.when)));
      setAsk({ state: 'ok', summary: ruleSummary(reply.rule, names), unmatched: reply.unmatched });
    } else {
      setAsk({ state: 'error', error: reply.error, unmatched: reply.unmatched });
    }
  };

  const finish = async (next: SmartRule | null) => {
    setSaving(true);
    const ok = await saveRule(organize, notify, collection, next);
    setSaving(false);
    if (ok) onOpenChange(false);
  };

  const change = (key: number, c: EditorCondition) =>
    setDrafts((ds) => ds.map((d) => (d.key === key ? { key, c } : d)));
  const drop = (key: number) => setDrafts((ds) => ds.filter((d) => d.key !== key));
  const add = (field: EditorField) =>
    setDrafts((ds) =>
      fromEditor(ds.map((d) => d.c)).length >= MAX_CONDITIONS
        ? ds
        : [...ds, ...keyed([blankEditorCondition(field)])],
    );
  const addable = addableFields(editing);

  // The dialog opens on what the user does first: the sentence, else the first condition's
  // values, else the first field to add (never on Close).
  const focusFirst = (e: Event) => {
    const root = e.target as HTMLElement | null;
    const target =
      root?.querySelector<HTMLElement>('[data-smart-sentence] input') ??
      root?.querySelector<HTMLElement>(
        '[data-smart-conditions] [data-smart-value], [data-smart-conditions] input',
      ) ??
      root?.querySelector<HTMLElement>('[data-smart-add]');
    if (!target) return;
    e.preventDefault();
    target.focus();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={saved ? t('smart.titleEdit', { name }) : t('smart.titleMake', { name })}
        description={t('smart.description')}
        className="w-[min(560px,calc(100vw-32px))]"
        data-smart-dialog=""
        onOpenAutoFocus={focusFirst}
        footer={
          <div className="smart-foot">
            {saved && (
              <Button
                type="button"
                variant="ghost"
                className="text-danger"
                disabled={saving}
                data-smart-remove=""
                onClick={() => void finish(null)}
              >
                {t('smart.remove')}
              </Button>
            )}
            <MatchPreview
              incomplete={incomplete}
              count={count}
              matches={count ? (matches ?? []) : []}
            />
            <div className="smart-foot-actions">
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!rule || saving}
                data-smart-save=""
                onClick={() => rule && void finish(rule)}
              >
                {count !== null ? t('smart.saveCount', { count }) : t('smart.save')}
              </Button>
            </div>
          </div>
        }
      >
        {sentenceOn && (
          <form onSubmit={suggest} className="mt-2 space-y-2" data-smart-sentence="">
            <label className="block text-[12px] font-medium text-muted" htmlFor={sentenceId}>
              {t('smart.ask.label')}
            </label>
            <div className="flex gap-2">
              <Input
                id={sentenceId}
                value={sentence}
                maxLength={300}
                placeholder={t('smart.ask.placeholder')}
                onChange={(e) => setSentence(e.target.value)}
              />
              <Button
                type="submit"
                variant="soft"
                disabled={!sentence.trim() || ask?.state === 'busy'}
                aria-busy={ask?.state === 'busy' || undefined}
                data-smart-suggest=""
              >
                {ask?.state === 'busy' && (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden
                    data-smart-spinner=""
                  />
                )}
                {t('smart.ask.go')}
              </Button>
            </div>
            <AskNote ask={ask} />
          </form>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-muted">{t('smart.match')}</span>
          <Segmented<'all' | 'any'>
            size="sm"
            label={t('smart.match')}
            value={match}
            onChange={setMatch}
            options={[
              { value: 'all', label: t('smart.match.all') },
              { value: 'any', label: t('smart.match.any') },
            ]}
          />
        </div>

        <ul className="m-0 mt-3 list-none space-y-2 p-0" data-smart-conditions="">
          {drafts.map(({ key, c }) => (
            <li key={key}>
              <ConditionEditor
                condition={c}
                match={match}
                selfId={collection.id}
                onChange={(x) => change(key, x)}
                onRemove={() => drop(key)}
              />
            </li>
          ))}
        </ul>
        {drafts.length === 0 && (
          <p className="mt-1 text-[12.5px] text-muted" data-smart-empty="">
            {t(sentenceOn ? 'smart.empty' : 'smart.emptyByHand')}
          </p>
        )}

        {when.length < MAX_CONDITIONS && addable.length > 0 && (
          <div className="mt-3" role="group" aria-label={t('smart.add')}>
            <p className="mb-1.5 text-[12px] font-medium text-muted">{t('smart.add')}</p>
            <div className="flex flex-wrap gap-1.5">
              {addable.map((f) => (
                <button
                  key={f}
                  type="button"
                  className="smart-chip pressable"
                  data-smart-add={f}
                  onClick={() => add(f)}
                >
                  <Plus className="size-3" aria-hidden />
                  {t(`smart.field.${f}`)}
                </button>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * What the rule matches now, beside Save (which carries the count): a few of the matches as small
 * pictures, "+N" for the rest, and the count said to screen readers as it changes.
 */
function MatchPreview({
  incomplete,
  count,
  matches,
}: {
  incomplete: boolean;
  count: number | null;
  matches: readonly Row[];
}) {
  const { library } = useApp();
  return (
    <div className="smart-preview" data-smart-preview="" aria-live="polite">
      {incomplete ? (
        <span className="smart-preview-note">{t('smart.incomplete')}</span>
      ) : count === 0 ? (
        <span className="smart-preview-note">{t('smart.nothing')}</span>
      ) : count !== null ? (
        <>
          <span className="smart-thumbs" aria-hidden>
            {matches.slice(0, THUMBS).map((item) => (
              <MatchThumb key={item.id} item={item} assets={library.assets} />
            ))}
            {count > THUMBS && (
              <span className="smart-thumb smart-thumb-more">
                {t('smart.moreMatches', { count: count - THUMBS })}
              </span>
            )}
          </span>
          <span className="sr-only">{t('smart.preview', { count })}</span>
        </>
      ) : null}
    </div>
  );
}

/** One match as a small square: its picture, else its first letter on paper. */
function MatchThumb({ item, assets }: { item: Row; assets: Map<string, Row[]> | undefined }) {
  const asset = cardAsset(item, assets?.get(item.id));
  if (asset) return <AssetImage asset={asset} alt="" className="smart-thumb" />;
  const title = String(item.title ?? item.body_md ?? '').trim();
  return (
    <span className="smart-thumb smart-thumb-paper" data-smart-thumb="paper">
      {[...title][0]?.toUpperCase() ?? ''}
    </span>
  );
}

function AskNote({ ask }: { ask: Ask | null }) {
  if (!ask) return null;
  if (ask.state === 'busy')
    return (
      <p className="text-[12.5px] text-muted" role="status" data-smart-ask="busy">
        {t('smart.ask.busy')}
      </p>
    );
  const unmatched = ask.unmatched.length > 0 && (
    <span className="block" data-smart-unmatched="">
      {t('smart.ask.unmatched', { list: ask.unmatched.join(', ') })}
    </span>
  );
  if (ask.state === 'error')
    return (
      <p className="text-[12.5px] text-danger" role="alert" data-smart-ask="error">
        {t(`smart.ask.error.${ask.error}`)}
        {unmatched && <span className="text-muted">{unmatched}</span>}
      </p>
    );
  return (
    <div
      className="rounded-lg border border-line px-3 py-2 text-[12.5px]"
      role="status"
      data-smart-ask="ok"
    >
      <span className="flex items-center gap-1.5 font-medium">
        <Sparkles className="size-3.5 shrink-0 text-muted" aria-hidden />
        {t('smart.ask.suggested', { summary: ask.summary })}
      </span>
      <span className="block text-muted">{t('smart.ask.check')}</span>
      {unmatched && <span className="text-muted">{unmatched}</span>}
    </div>
  );
}

function ConditionEditor({
  condition: c,
  match,
  selfId,
  onChange,
  onRemove,
}: {
  condition: EditorCondition;
  match: 'all' | 'any';
  selfId: string;
  onChange(c: EditorCondition): void;
  onRemove(): void;
}) {
  const key = editorField(c);
  const field = t(`smart.field.${key}`);
  return (
    <div
      className={cn('smart-condition', editorEmpty(c) && 'is-empty')}
      data-smart-condition={key}
      role="group"
      aria-label={field}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{field}</span>
        {/* Read is one of two values already ("Not read yet", "Read"): no "is not" beside it. */}
        {c.field !== 'read' && (
          <Segmented
            size="sm"
            label={t('smart.notLabel', { field })}
            value={c.not ? 'not' : 'is'}
            onChange={(v) => onChange({ ...c, not: v === 'not' || undefined } as EditorCondition)}
            options={[
              { value: 'is', label: t('smart.not.off') },
              { value: 'not', label: t('smart.not.on') },
            ]}
          />
        )}
        <Button
          type="button"
          variant="ghost"
          size="iconSm"
          aria-label={t('smart.removeCondition', { field })}
          onClick={onRemove}
        >
          <X />
        </Button>
      </div>
      <div className="mt-2">
        {c.field === 'pick' ? (
          <PickValues condition={c} match={match} onChange={onChange} />
        ) : (
          <Values condition={c} selfId={selfId} onChange={onChange} />
        )}
      </div>
    </div>
  );
}

/**
 * The Kind picker's two sections: what the page is (its kind) and how it was saved (its type).
 * Article, Product and Video are offered once, as kinds; a type the picker no longer offers that a
 * stored rule holds (type article) stays listed while chosen, so it can be taken out.
 */
function PickValues({
  condition: c,
  match,
  onChange,
}: {
  condition: PickCondition;
  match: 'all' | 'any';
  onChange(c: EditorCondition): void;
}) {
  const flip = (list: string[], v: string) =>
    list.includes(v) ? list.filter((x) => x !== v) : withEntry(list, v);
  const types = [...PICK_TYPES, ...c.types.filter((x) => !PICK_TYPES.includes(x))];
  const sections = [
    { id: 'kinds', label: t('smart.pick.kinds'), field: 'kind', options: RULE_KINDS },
    { id: 'types', label: t('smart.pick.types'), field: 'type', options: types },
  ] as const;
  return (
    <div className="space-y-2.5">
      {sections.map((s) => {
        const chosen = s.id === 'kinds' ? c.kinds : c.types;
        return (
          <div key={s.id} role="group" aria-label={s.label} data-smart-pick={s.id}>
            <p className="smart-pick-label">{s.label}</p>
            <div className="flex flex-wrap gap-1.5">
              {s.options.map((o) => (
                <Toggle
                  key={o}
                  value={o}
                  on={chosen.includes(o)}
                  label={valueLabel(s.field, o)}
                  onClick={() =>
                    onChange(
                      s.id === 'kinds'
                        ? { ...c, kinds: flip(c.kinds, o) }
                        : { ...c, types: flip(c.types, o) },
                    )
                  }
                />
              ))}
            </div>
          </div>
        );
      })}
      {c.kinds.length > 0 && c.types.length > 0 && (
        <p className="text-[12px] text-muted" data-smart-pick-both="">
          {t(match === 'all' ? 'smart.pick.both' : 'smart.pick.either')}
        </p>
      )}
    </div>
  );
}

function Toggle({
  on,
  label,
  onClick,
  value,
}: {
  on: boolean;
  label: string;
  onClick(): void;
  value: string;
}) {
  return (
    <button
      type="button"
      className="smart-chip pressable"
      aria-pressed={on}
      data-smart-value={value}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function Values({
  condition: c,
  selfId,
  onChange,
}: {
  condition: Condition;
  selfId: string;
  onChange(c: Condition): void;
}) {
  const { library } = useApp();
  const { index } = library;
  if ('in' in c) {
    const flip = (v: string) =>
      onChange({
        ...c,
        in: c.in.includes(v) ? c.in.filter((x) => x !== v) : withEntry(c.in, v),
      });
    if (c.field === 'collection') {
      const known = index.collections.filter((x) => x.id !== selfId);
      const lower = new Set(c.in.map((id) => id.toLowerCase()));
      // A chosen collection that was deleted since stays listed, so it can be taken out.
      const gone = c.in.filter((id) => !known.some((x) => x.id.toLowerCase() === id.toLowerCase()));
      if (!known.length && !gone.length)
        return <p className="text-[12.5px] text-muted">{t('smart.noCollections')}</p>;
      return (
        <div className="flex max-h-[160px] flex-wrap gap-1.5 overflow-y-auto">
          {known.map((x) => (
            <Toggle
              key={x.id}
              value={x.id}
              on={lower.has(x.id.toLowerCase())}
              label={String(x.name ?? '')}
              onClick={() =>
                onChange({
                  ...c,
                  in: lower.has(x.id.toLowerCase())
                    ? c.in.filter((id) => id.toLowerCase() !== x.id.toLowerCase())
                    : withEntry(c.in, x.id),
                })
              }
            />
          ))}
          {gone.map((id) => (
            <Toggle
              key={id}
              value={id}
              on
              label={t('smart.goneCollection')}
              onClick={() => flip(id)}
            />
          ))}
        </div>
      );
    }
    // Kind and type are the Kind picker's (PickValues); only tags and sites are left here.
    if (c.field === 'tag' || c.field === 'site')
      return <EntryList condition={{ ...c, field: c.field }} onChange={onChange} />;
    return null;
  }
  if ('has' in c)
    return (
      <Input
        value={c.has}
        maxLength={MAX_TEXT}
        placeholder={t('smart.text.placeholder')}
        aria-label={t('smart.field.text')}
        onChange={(e) => onChange({ ...c, has: e.target.value })}
      />
    );
  if ('days' in c) return <DaysField condition={c} onChange={onChange} />;
  return (
    <Segmented
      size="sm"
      label={t('smart.field.read')}
      value={c.is ? 'yes' : 'no'}
      onChange={(v) => onChange({ ...c, is: v === 'yes' })}
      options={[
        { value: 'no', label: t('smart.read.no') },
        { value: 'yes', label: t('smart.read.yes') },
      ]}
    />
  );
}

/** A whole number of days in range, or null while the field holds something else. */
function daysValue(text: string): number | null {
  if (!/^\s*\d+\s*$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_DAYS ? n : null;
}

/** A typed number of days as the rule stores it: rounded and kept in range (1 when empty). */
function clampDays(text: string): number {
  const n = Math.round(Number(text));
  return Number.isFinite(n) && text.trim() !== '' ? Math.min(Math.max(n, 1), MAX_DAYS) : 1;
}

/**
 * "In the last N days": the field keeps what is typed (an empty field while the user retypes), the
 * rule takes each whole number in range as it is typed, and leaving the field puts it in range.
 */
function DaysField({
  condition: c,
  onChange,
}: {
  condition: Condition & { field: 'saved'; days: number };
  onChange(c: Condition): void;
}) {
  const [text, setText] = useState(String(c.days));
  // A new value from outside (a suggestion) replaces what is typed; the user's own typing does not.
  useEffect(() => {
    setText((now) => (daysValue(now) === c.days ? now : String(c.days)));
  }, [c.days]);
  const settle = () => {
    const days = clampDays(text);
    setText(String(days));
    if (days !== c.days) onChange({ ...c, days });
  };
  return (
    <label className="flex items-center gap-2 text-[13px]">
      <span>{t('smart.saved.before')}</span>
      <Input
        type="number"
        min={1}
        max={MAX_DAYS}
        step={1}
        className="w-20"
        value={text}
        aria-label={t('smart.saved.label')}
        onChange={(e) => {
          setText(e.target.value);
          const days = daysValue(e.target.value);
          if (days !== null && days !== c.days) onChange({ ...c, days });
        }}
        onBlur={settle}
        onKeyDown={(e) => {
          if (e.key === 'Enter') settle();
        }}
      />
      <span>{t('smart.saved.days', { count: c.days })}</span>
    </label>
  );
}

/** Tags and sites: what is chosen, as chips that come off, and a field that adds one. */
function EntryList({
  condition: c,
  onChange,
}: {
  condition: Condition & { field: 'tag' | 'site'; in: string[] };
  onChange(c: Condition): void;
}) {
  const { library } = useApp();
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const isTag = c.field === 'tag';
  const suggestions = useMemo(() => {
    if (isTag) return library.index.tagNames().map((n) => n.norm);
    const sites = new Set<string>();
    for (const item of library.index.items) {
      const d = item.source_domain;
      if (typeof d === 'string' && d && item.deleted_at == null) sites.add(d);
    }
    return [...sites].sort();
  }, [library.index, isTag]);
  const listId = useId();
  const commit = () => {
    const value = isTag ? ruleTag(text) : ruleSite(text);
    if (!value) {
      setBad(text.trim() !== '');
      return;
    }
    onChange({ ...c, in: withEntry(c.in, value) });
    setText('');
    setBad(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    commit();
  };
  return (
    <div className="space-y-1.5">
      {c.in.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {c.in.map((v) => (
            <span key={v} className="smart-chip" data-on="" data-smart-value={v}>
              {v}
              <button
                type="button"
                className="smart-chip-x pressable"
                aria-label={t('smart.removeEntry', { value: v })}
                onClick={() => onChange({ ...c, in: c.in.filter((x) => x !== v) })}
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Input
          value={text}
          list={listId}
          placeholder={t(isTag ? 'smart.tag.placeholder' : 'smart.site.placeholder')}
          aria-label={t(isTag ? 'smart.tag.placeholder' : 'smart.site.placeholder')}
          aria-invalid={bad || undefined}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={onKey}
        />
        <Button type="button" variant="soft" disabled={!text.trim()} onClick={commit}>
          {t('smart.entry.add')}
        </Button>
        <datalist id={listId}>
          {suggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>
      {bad && (
        <p className="text-[12px] text-danger" role="alert">
          {t(isTag ? 'smart.tag.invalid' : 'smart.site.invalid')}
        </p>
      )}
    </div>
  );
}

// The sidebar's search field (WP-10.21, R-06, 07 §4.1): a compact field pinned under the logo,
// outside the scrolling list. A term becomes a chip on Return; chips wrap under the field;
// suggestions open in a popover under it (types, tags, colors, dates); Filters opens to the right
// of the sidebar from the sliders button. Results show in the main area. Escape steps back:
// suggestions, then the typing, then the chips, then the route before the search.
import { Bookmark, SlidersHorizontal, X, Search as SearchIcon } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { chipKind, parseChip, typeWord } from '@/core/chips';
import { COLOR_BUCKETS, filterSwatch } from '@/core/colors';
import { CATEGORIES } from '@/core/scope';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { sidebarCounts } from '@/ui/library/counts';
import { ChipPill, WithinChip } from './chips';
import { useSearch } from './context';

export const DATE_WORDS = [
  'today',
  'yesterday',
  'this week',
  'last week',
  'this month',
  'past 7 days',
];

const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

export function SidebarSearch({
  onSubmit,
  onBlurEmpty,
}: {
  /** Return or a suggestion was used (the phone drawer closes). */
  onSubmit?(): void;
  /** The field lost the focus with nothing in it (a folded sidebar folds again). */
  onBlurEmpty?(): void;
}) {
  const search = useSearch();
  const { chips, typing } = search;
  const { library, local, notify, calendar } = useApp();
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();

  const suggestions = useMemo(() => {
    const q = typing.trim().toLowerCase();
    const out: string[] = [];
    const tags = library.index.tagNames().slice(0, 200);
    if (q.startsWith('#')) {
      for (const tag of tags) if (tag.norm.startsWith(q.slice(1))) out.push(`#${tag.display}`);
    } else if (q) {
      for (const c of CATEGORIES) if (typeWord(c).startsWith(q)) out.push(typeWord(c));
      for (const tag of tags) if (tag.norm.startsWith(q)) out.push(`#${tag.display}`);
      for (const color of COLOR_BUCKETS) if (color.startsWith(q)) out.push(color);
      for (const d of DATE_WORDS) if (d.startsWith(q)) out.push(d);
    } else {
      out.push(
        ...CATEGORIES.slice(0, 4).map(typeWord),
        ...tags.slice(0, 4).map((x) => `#${x.display}`),
        'last week',
      );
    }
    return [...new Set(out)].filter((s) => !chips.includes(s)).slice(0, 8);
  }, [typing, library.index, chips]);
  const showSuggestions = focused && open && suggestions.length > 0;

  const add = (text: string) => {
    search.addChip(text);
    setActive(-1);
    onSubmit?.();
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a <= 0 ? suggestions.length - 1 : a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (showSuggestions && active >= 0) add(suggestions[active]);
      else if (typing.trim()) add(typing);
      else onSubmit?.();
    } else if (e.key === 'Backspace' && !typing && chips.length) {
      search.setChips(chips.slice(0, -1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // One step back per press: suggestions, typing, chips, then out of the search.
      if (showSuggestions) {
        setOpen(false);
        setActive(-1);
      } else if (typing) {
        search.setTyping('');
        setOpen(false);
      } else if (chips.length || search.within) {
        search.clear();
        search.exit();
      } else {
        search.exit();
        e.currentTarget.blur();
      }
    }
  };

  const save = async () => {
    const name = chips.join(' ');
    await local.searches.put({ id: crypto.randomUUID(), name, chips, createdAt: Date.now() });
    notify(t('search.saved', { name }));
  };

  const hasContent = chips.length > 0 || typing.length > 0;
  const now = Date.now();
  return (
    <div ref={box} className="sb-search relative" data-focused={focused || undefined}>
      <div
        className={cn('sb-field', focused && 'is-focused')}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            search.field.current?.focus();
          }
        }}
      >
        <SearchIcon className="size-3.5 shrink-0 text-muted" aria-hidden />
        <input
          ref={search.field}
          value={typing}
          onChange={(e) => {
            search.setTyping(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={onKey}
          onFocus={() => {
            setFocused(true);
            setOpen(true);
          }}
          onBlur={() => {
            setFocused(false);
            setActive(-1);
            // Moving into the filters or the chips keeps the search where it is.
            setTimeout(() => {
              if (box.current?.contains(document.activeElement)) return;
              if (document.querySelector('[data-search-filters]')) return;
              if (!search.field.current?.value && !chips.length) onBlurEmpty?.();
            }, 0);
          }}
          placeholder={chips.length ? t('search.more') : t('search.placeholder')}
          aria-label={t('search.label')}
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showSuggestions && active >= 0 ? `${listId}-${active}` : undefined}
          data-search
          spellCheck={false}
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted"
        />
        {!hasContent && (
          <kbd className="sb-kbd" aria-hidden>
            {isMac() ? t('search.shortcutMac') : t('search.shortcutOther')}
          </kbd>
        )}
        {hasContent && (
          <Tip label={t('search.clear')}>
            <button
              type="button"
              className="sb-icon pressable"
              aria-label={t('search.clear')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => search.clear()}
            >
              <X className="size-3.5" />
            </button>
          </Tip>
        )}
        {/* Always mounted (audit AU-1): it used to render only while the field had the focus, so
            Tab moved the focus to it, the field's blur unmounted it, and the focus fell to the
            body; the next Tab came back to the field, forever. The stylesheet shows it while the
            focus is anywhere in the search (the field or this button), with chips, or open. */}
        <FiltersPopover
          open={filtersOpen}
          shown={chips.length > 0 || filtersOpen}
          onOpenChange={setFiltersOpen}
          onAdd={(chip) => search.addChip(chip)}
        />
      </div>
      {showSuggestions && (
        <ul id={listId} role="listbox" aria-label={t('search.suggestions')} className="sb-suggest">
          {suggestions.map((s, i) => {
            const meaning = parseChip(s, now, calendar);
            return (
              <li
                key={s}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => add(s)}
                className="sb-suggest-row"
              >
                {meaning.kind === 'color' ? (
                  <span
                    className="sb-swatch size-3"
                    style={{ background: filterSwatch(meaning.color) }}
                    aria-hidden
                  />
                ) : null}
                <span className="min-w-0 flex-1 truncate">{s}</span>
                <span className="text-[11px] text-muted">{t(`chip.${chipKind(meaning)}`)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {(chips.length > 0 || search.within) && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {search.within && <WithinChip within={search.within} onRemove={search.dropWithin} />}
          {chips.map((chip) => (
            <ChipPill
              key={chip}
              chip={chip}
              onRemove={() => search.setChips(chips.filter((c) => c !== chip))}
            />
          ))}
          {chips.length > 0 && (
            <Tip label={t('search.save')}>
              <button
                type="button"
                className="sb-icon pressable size-6!"
                aria-label={t('search.save')}
                onClick={() => void save()}
              >
                <Bookmark className="size-3.5" />
              </button>
            </Tip>
          )}
        </div>
      )}
    </div>
  );
}

function FiltersPopover({
  open,
  shown,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  /** Shown with the focus outside the search too (chips, the popover open). */
  shown: boolean;
  onOpenChange(open: boolean): void;
  onAdd(chip: string): void;
}) {
  const { library, calendar } = useApp();
  // Types with nothing in them are left out (audit #25).
  const types = useMemo(() => {
    const counts = sidebarCounts(library.index, Date.now(), calendar).categories;
    return CATEGORIES.filter((c) => counts[c] > 0);
  }, [library.index, calendar]);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tip label={t('search.filters')}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn('sb-icon sb-filters pressable', open && 'is-on')}
            data-shown={shown || undefined}
            aria-label={t('search.filters')}
            onMouseDown={(e) => e.preventDefault()}
          >
            <SlidersHorizontal className="size-3.5" />
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={14}
        className="w-[300px] space-y-3.5"
        data-search-filters
      >
        {types.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-[12px] font-medium text-muted">{t('filters.types')}</h3>
            <div className="flex flex-wrap gap-1.5">
              {types.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="sb-filter pressable"
                  onClick={() => onAdd(typeWord(c))}
                >
                  {t(`category.${c}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <h3 className="mb-1.5 text-[12px] font-medium text-muted">{t('filters.colors')}</h3>
          <div className="flex flex-wrap gap-1.5">
            {COLOR_BUCKETS.map((c) => (
              <Tip key={c} label={t(`color.${c}`)}>
                <button
                  type="button"
                  onClick={() => onAdd(c)}
                  aria-label={t(`color.${c}`)}
                  className="sb-swatch pressable size-6"
                  style={{ background: filterSwatch(c) }}
                />
              </Tip>
            ))}
          </div>
        </div>
        <div>
          <h3 className="mb-1.5 text-[12px] font-medium text-muted">{t('filters.dates')}</h3>
          <div className="flex flex-wrap gap-1.5">
            {DATE_WORDS.map((d) => (
              <button
                key={d}
                type="button"
                className="sb-filter pressable"
                onClick={() => onAdd(d)}
              >
                {t(`date.${d.replaceAll(' ', '_')}`)}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[12px] leading-snug text-muted">{t('filters.hint')}</p>
      </PopoverContent>
    </Popover>
  );
}

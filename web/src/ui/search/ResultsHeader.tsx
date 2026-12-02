// The head of search results in the main area (R-07, 07 §4.3): "Results for “lamp”" or "12
// results" for chips alone, the count, the scope chip and Clear; the coverage line under it. With
// nothing found, plain text says so in its own words; the chip wording is kept for chips (audit
// #22). The count is what the results show: the cards and the lines found on collection pages
// (PageHits.tsx; round 2: "Results for “Pantry Closet” 0" stood over one page line).
import type { Coverage } from '@/core/search';
import { t } from '@/messages/t';
import { WithinChip } from './chips';
import { useSearch } from './context';

export function ResultsHeader({
  count,
  lines,
  coverage,
  notHereYet,
}: {
  /** The cards shown. */
  count: number;
  /** The page lines shown above them. */
  lines: number;
  coverage: Coverage | null;
  notHereYet: number;
}) {
  const search = useSearch();
  const q = search.typing.trim();
  const shown = count + lines;
  return (
    <header className="results-head" data-results>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
        <h1 className="font-display text-[26px] leading-tight tracking-[-0.01em]">
          {q ? t('search.resultsFor', { q }) : t('search.results', { count: shown })}
        </h1>
        {q && <span className="text-[13px] text-muted tabular-nums">{shown}</span>}
        {search.within && (
          <WithinChip within={search.within} onRemove={search.dropWithin} className="self-center" />
        )}
        <button
          type="button"
          className="results-clear pressable ml-auto self-center"
          onClick={() => search.clear()}
        >
          {t('search.clearShort')}
        </button>
      </div>
      {coverage && (
        <p className="mt-1.5 text-[12px] text-muted" aria-live="polite">
          {t(`search.coverage.${coverage}`)}
          {notHereYet > 0 && ` ${t('search.notHereYet', { count: notHereYet })}`}
        </p>
      )}
    </header>
  );
}

/** Nothing found: plain text says what was looked for; chips keep their own advice. */
export function NoResults() {
  const search = useSearch();
  const q = search.typing.trim();
  const chipsOnly = search.chips.length > 0;
  return (
    <div className="grid place-items-center gap-4 py-24 text-center" data-no-results>
      <p className="font-display max-w-[460px] text-[21px] leading-snug text-muted italic">
        {chipsOnly ? t('empty.search') : t('empty.searchText', { q })}
      </p>
      <button
        type="button"
        className="results-clear pressable"
        onClick={() => {
          search.clear();
          search.field.current?.focus();
        }}
      >
        {t('search.clearSearch')}
      </button>
    </div>
  );
}

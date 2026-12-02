// Home with nothing to show (07 §4.2): an empty library says how to start; an empty "Not in a
// collection" set says nothing is waiting and offers Everything; filters with no match offer to
// clear them.
import { t } from '@/messages/t';
import type { HomeSet } from '@/ui/route';

export function HomeEmpty({
  set,
  filtered,
  libraryEmpty,
  onEverything,
  onClearFilters,
}: {
  set: HomeSet;
  filtered: boolean;
  libraryEmpty: boolean;
  onEverything(): void;
  onClearFilters(): void;
}) {
  let line: string;
  let action: { label: string; run(): void } | null = null;
  if (libraryEmpty) line = t('empty.all');
  else if (filtered) {
    line = t('home.emptyFiltered');
    action = { label: t('home.clearFilters'), run: onClearFilters };
  } else if (set === 'unsorted') {
    line = t('home.emptyUnsorted');
    action = { label: t('home.everything'), run: onEverything };
  } else line = t('empty.all');
  return (
    <div className="grid place-items-center gap-3 py-24 text-center" data-home-empty>
      <p className="font-display max-w-[460px] text-[21px] leading-snug text-muted italic">
        {line}
      </p>
      {action && (
        <button type="button" className="home-link pressable" onClick={action.run}>
          {action.label}
        </button>
      )}
    </div>
  );
}

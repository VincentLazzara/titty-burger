// Home's feed bar (R-03, 07 §4.2): the set control "Not in a collection · Everything" with its
// counts, then the chips: Favorites (it combines with the rest) and one type at a time, only the
// types the set has. The chosen chips are in the address, so Back and links work.
import { Heart } from 'lucide-react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import type { HomeFilter, HomeSet } from '@/ui/route';
import type { HomeChip } from './feed';
import { Segmented } from '@/ui/kit/segmented';

export function FeedBar({
  set,
  counts,
  filters,
  chips,
  favorites,
  onSet,
  onFilters,
}: {
  set: HomeSet;
  counts: { unsorted: number; all: number };
  filters: HomeFilter[];
  chips: HomeChip[];
  /** Favorites in the set (the chip shows when there are any or it is on). */
  favorites: number;
  onSet(set: HomeSet): void;
  onFilters(filters: HomeFilter[]): void;
}) {
  const fav = filters.includes('favorites');
  const type = filters.find((f) => f !== 'favorites') ?? null;
  const toggleType = (f: HomeFilter) =>
    onFilters([...(fav ? (['favorites'] as HomeFilter[]) : []), ...(type === f ? [] : [f])]);
  return (
    <div className="home-feedbar" data-feed-bar>
      <Segmented<HomeSet>
        label={t('home.set')}
        value={set}
        onChange={onSet}
        options={[
          { value: 'unsorted', label: t('home.unsorted'), count: counts.unsorted },
          { value: 'all', label: t('home.everything'), count: counts.all },
        ]}
      />
      <div className="home-chips" role="group" aria-label={t('home.filters')}>
        {(favorites > 0 || fav) && (
          <button
            type="button"
            aria-pressed={fav}
            className={cn('home-chip pressable', fav && 'is-on')}
            onClick={() =>
              onFilters(fav ? filters.filter((f) => f !== 'favorites') : ['favorites', ...filters])
            }
          >
            <Heart className="size-3.5" aria-hidden />
            {t('home.filter.favorites')}
          </button>
        )}
        {chips.map((c) => (
          <button
            key={c.filter}
            type="button"
            aria-pressed={type === c.filter}
            className={cn('home-chip pressable', type === c.filter && 'is-on')}
            onClick={() => toggleType(c.filter)}
          >
            {t(`home.filter.${c.filter}`)}
            <span className="home-chip-count">{c.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

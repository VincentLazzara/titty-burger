// A search chip and the scope chip "in Lisbon trip ×" (R-07), as pills that wrap under the field.
import {
  CalendarDays,
  Globe,
  Hash,
  Minus,
  Palette,
  Shapes,
  Type,
  X,
  type LucideIcon,
} from 'lucide-react';
import { chipKind, parseChip, type ChipKind } from '@/core/chips';
import { filterSwatch } from '@/core/colors';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import type { Within } from './context';

const KIND_ICONS: Record<ChipKind, LucideIcon> = {
  text: Type,
  exclude: Minus,
  type: Shapes,
  tag: Hash,
  site: Globe,
  color: Palette,
  date: CalendarDays,
};

export function ChipPill({ chip, onRemove }: { chip: string; onRemove(): void }) {
  const { calendar } = useApp();
  const meaning = parseChip(chip, Date.now(), calendar);
  const kind = chipKind(meaning);
  const Icon = KIND_ICONS[kind];
  return (
    <span className={cn('sb-chip', kind === 'exclude' && 'text-danger')} data-chip={chip}>
      {meaning.kind === 'color' ? (
        <span
          className="sb-swatch size-2.5"
          style={{ background: filterSwatch(meaning.color) }}
          aria-hidden
        />
      ) : (
        <Icon className="size-3 text-muted" aria-hidden />
      )}
      <span className="sr-only">{t(`chip.${kind}`)}</span>
      <span className="min-w-0 truncate">{chip}</span>
      <button
        type="button"
        className="sb-chip-x pressable"
        aria-label={t('search.removeChip', { chip })}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** The name of the scope a search stays in. */
export function useWithinName(within: Within | null): string | null {
  const { library } = useApp();
  if (!within) return null;
  if (within.kind === 'trash') return t('scope.trash');
  return (
    (library.index.collectionById.get(within.id)?.name as string | undefined) ??
    t('scope.collectionGone')
  );
}

export function WithinChip({
  within,
  onRemove,
  className,
}: {
  within: Within;
  onRemove(): void;
  className?: string;
}) {
  const name = useWithinName(within) ?? '';
  return (
    <span className={cn('sb-chip sb-chip-within', className)} data-search-within>
      <span className="min-w-0 truncate">{t('search.within', { name })}</span>
      <button
        type="button"
        className="sb-chip-x pressable"
        aria-label={t('search.everywhere', { name })}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

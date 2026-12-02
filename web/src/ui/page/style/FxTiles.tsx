// An effect tile of the page header and background pickers (WP-10.65; the approved mockups'
// tiles): the page's own picture in that effect, drawn small by the effects worker, with its name
// under it. And the editor adapter the save helpers write through.
import type { EffectSpec } from '@/core/effects/types';
import type { PageEditor } from '@/core/page/editor';
import { thumbSpec } from '@/core/page/page_effects';
import { cn } from '@/lib/cn';
import { useRendered } from './pageFx';

/** The tile's picture, in CSS pixels: as in the mockups. */
export const TILE = { width: 96, height: 52 } as const;

export function FxTile({
  id,
  label,
  picked,
  onPick,
  source,
  spec,
  under,
  height = TILE.height,
}: {
  id: string;
  label: string;
  picked: boolean;
  onPick(): void;
  source: Blob | null;
  /** Null: the picture as it is (Plain, Photo). */
  spec: EffectSpec | null;
  under: string;
  height?: number;
}) {
  // Twice the tile's width for a 2x screen; the pattern shows at the size the mockup draws it.
  const shown = useRendered(
    source,
    spec ? thumbSpec(spec, TILE.width) : null,
    TILE.width * 2,
    under,
  );
  return (
    <button
      type="button"
      aria-pressed={picked}
      data-fx-tile={id}
      onClick={onPick}
      className={cn(
        'flex cursor-pointer flex-col gap-[5px] text-left outline-none',
        picked ? 'text-ink' : 'text-muted hover:text-ink',
      )}
    >
      <span
        className={cn(
          'relative block w-full overflow-hidden rounded-lg bg-surface-2 transition-shadow duration-(--dur-fast)',
          picked ? 'ring-2 ring-accent' : 'ring-1 ring-line',
          // The button draws no outline of its own: keyboard focus shows on the picture.
          'in-focus-visible:ring-2 in-focus-visible:ring-accent/70',
        )}
        style={{ height }}
      >
        {shown && (
          <img
            src={shown.url}
            alt=""
            draggable={false}
            className="img-fade absolute inset-0 size-full object-cover"
          />
        )}
      </span>
      <span className="text-[12px] font-medium">{label}</span>
    </button>
  );
}

/** A write that failed (and was told already by the page's `run`). */
export class NotSaved extends Error {
  override name = 'NotSaved';
}

type Run = <T>(fn: (editor: PageEditor) => Promise<T>) => Promise<T | undefined>;

/** The editor's attachPageMedia through the page's `run` (one edit after another; failures told). */
export function attachThroughRun(run: Run): Pick<PageEditor, 'attachPageMedia'> {
  return {
    attachPageMedia: async (...args) => {
      const ok = await run(async (ed) => {
        await ed.attachPageMedia(...args);
        return true;
      });
      if (!ok) throw new NotSaved('not saved');
    },
  };
}

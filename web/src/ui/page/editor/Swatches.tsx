// Color swatches for a page's text (WP-10.15): the text tones and the highlight washes, each
// drawn in the page's current light or dark colors, the one in use ringed. The floating toolbar
// and the Format panel share them.
import { Ban, Baseline, Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import { HIGHLIGHT_TONES, TEXT_TONES, textTone, washTone } from './extensions';

export function TextSwatches({
  value,
  onPick,
  className,
}: {
  /** The color in use (a stored hex), or null for the default. */
  value: string | null;
  onPick(hex: string | null): void;
  className?: string;
}) {
  const current = value ? (textTone(value) ?? 'custom') : 'default';
  return (
    <div
      className={cn('page-swatches', className)}
      data-kind="text"
      role="group"
      aria-label={t('page.format.colorTitle')}
    >
      <Tip label={t('page.tone.default')}>
        <button
          type="button"
          className="page-swatch"
          data-kind="text"
          data-tone="default"
          aria-pressed={current === 'default'}
          aria-label={t('page.format.colorTone', { tone: t('page.tone.default') })}
          onClick={() => onPick(null)}
        >
          <Baseline className="size-4" strokeWidth={2.2} aria-hidden />
        </button>
      </Tip>
      {TEXT_TONES.map((tone) => (
        <Tip key={tone.id} label={t(`page.tone.${tone.id}`)}>
          <button
            type="button"
            className="page-swatch"
            data-kind="text"
            data-tone={tone.id}
            aria-pressed={current === tone.id}
            aria-label={t('page.format.colorTone', { tone: t(`page.tone.${tone.id}`) })}
            onClick={() => onPick(tone.hex)}
          >
            <Baseline className="size-4" strokeWidth={2.2} aria-hidden />
          </button>
        </Tip>
      ))}
    </div>
  );
}

export function WashSwatches({
  value,
  active,
  onPick,
  className,
}: {
  /** The highlight color in use, or null for the plain marker. */
  value: string | null;
  /** True when the text is highlighted. */
  active: boolean;
  /** null removes the highlight. */
  onPick(hex: string | null): void;
  className?: string;
}) {
  const current = !active ? 'none' : value ? (washTone(value) ?? 'custom') : 'yellow';
  return (
    <div
      className={cn('page-swatches', className)}
      data-kind="wash"
      role="group"
      aria-label={t('page.format.highlightTitle')}
    >
      <Tip label={t('page.format.noHighlight')}>
        <button
          type="button"
          className="page-swatch"
          data-kind="wash"
          data-wash="none"
          aria-pressed={current === 'none'}
          aria-label={t('page.format.noHighlight')}
          onClick={() => onPick(null)}
        >
          <Ban className="size-3.5" aria-hidden />
        </button>
      </Tip>
      {HIGHLIGHT_TONES.map((tone) => (
        <Tip key={tone.id} label={t(`page.tone.${tone.id}`)}>
          <button
            type="button"
            className="page-swatch"
            data-kind="wash"
            data-wash={tone.id}
            aria-pressed={current === tone.id}
            aria-label={t('page.format.highlightTone', { tone: t(`page.tone.${tone.id}`) })}
            onClick={() => onPick(tone.hex)}
          >
            {current === tone.id && <Check className="size-3" strokeWidth={3} aria-hidden />}
          </button>
        </Tip>
      ))}
    </div>
  );
}

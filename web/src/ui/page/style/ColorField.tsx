// A color of a collection page's style (WP-10.15, ADR-0013 §3; Craft's Document color and Text
// color): a field in the Style panel that opens swatches, a suggested color, "Automatic" (the
// style's own), and a custom color from the system picker or typed as hex. A typed or dragged
// color is written once it settles, so one pick is one undo step; a color still settling when
// the popover closes is written then. Given the ground it sits on, the field warns when its color
// does not read there (4.5:1) and offers the nearest one of the same hue that does.
import { Check, Pipette, Sparkles, TriangleAlert } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { contrastRatio, readableOn } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { gridKeys } from './gridNav';
import { useFieldPlacement } from './useNarrow';

const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

/** `#rrggbb` from what the user typed (`abc`, `#aabbcc`), or null. */
export function parseHex(input: string): string | null {
  const m = HEX.exec(input.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h.toLowerCase()}`;
}

export function SwatchGrid({
  colors,
  value,
  onPick,
  label,
}: {
  colors: readonly string[];
  value: string | null;
  onPick(color: string): void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="style-swatches" onKeyDown={gridKeys}>
      {colors.map((c) => {
        const on = value?.toLowerCase() === c;
        return (
          <button
            key={c}
            type="button"
            data-grid-cell=""
            className="style-swatch"
            style={{ background: c }}
            aria-label={t('page.style.swatch', { color: c })}
            aria-pressed={on}
            onClick={() => onPick(c)}
          >
            {on && <Check className="style-swatch-check" aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A custom color: the system picker and a hex field; writes once the color settles, or when the
 * field goes away first, always through the newest `onPick`.
 */
export function CustomColor({
  value,
  onPick,
  label,
}: {
  value: string | null;
  onPick(color: string): void;
  label: string;
}) {
  const [text, setText] = useState(value ?? '');
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  const latest = useRef(onPick);
  useEffect(() => {
    latest.current = onPick;
  });
  useEffect(() => setText(value ?? ''), [value]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const c = pending.current;
      pending.current = null;
      if (c) latest.current(c);
    },
    [],
  );
  const settle = (c: string) => {
    setDraft(c);
    setText(c);
    pending.current = c;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      pending.current = null;
      setDraft(null);
      latest.current(c);
    }, 260);
  };
  const commitText = () => {
    const c = parseHex(text);
    if (c && c !== value) onPick(c);
    else setText(value ?? '');
  };
  const shown = draft ?? value ?? '#888888';
  return (
    <div className="flex items-center gap-2">
      <Tip label={label} side="top">
        <label className="style-custom-color">
          <span className="sr-only">{label}</span>
          <span className="style-custom-color-ring" style={{ background: shown }} aria-hidden>
            <Pipette className="size-3.5" />
          </span>
          <input
            type="color"
            value={shown}
            onChange={(e) => settle(e.target.value.toLowerCase())}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      </Tip>
      <input
        value={text}
        spellCheck={false}
        maxLength={7}
        aria-label={t('page.style.hex')}
        placeholder={t('page.style.hexPlaceholder')}
        onChange={(e) => setText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitText();
          }
        }}
        className="h-8 w-full min-w-0 rounded-lg border border-line bg-surface px-2.5 font-mono text-[12px] text-ink uppercase transition-colors placeholder:text-muted placeholder:normal-case hover:border-ink/20 focus-visible:border-ink/30 focus-visible:outline-none"
      />
    </div>
  );
}

export interface ColorFieldProps {
  label: string;
  /** The page's own color; null follows the style. */
  value: string | null;
  /** The color the page shows now (own or from the style); null is the library's. */
  shown: string | null;
  swatches: readonly string[];
  /** A color that reads well here (the suggested text color). */
  suggestion?: string | null;
  onChange(color: string | null): void;
  /** The color the field's color sits on; when given, a color that does not read there warns. */
  ground?: string | null;
  /** Shown under the field: a contrast warning. */
  children?: ReactNode;
}

/** "Low contrast (r:1)" under a color field, with a button that writes `fix`. */
export function ContrastWarning({
  ratio,
  fix,
  onFix,
}: {
  ratio: number;
  fix: string;
  onFix(): void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      role="status"
      className="style-warning"
      initial={reduce ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {t('page.style.lowContrast', { ratio: ratio.toFixed(1) })}
      </span>
      <button type="button" className="style-warning-fix" onClick={onFix}>
        <span className="style-dot size-3" style={{ background: fix }} />
        {t('page.style.useSuggested')}
      </button>
    </motion.div>
  );
}

export function ColorField({
  label,
  value,
  shown,
  swatches,
  suggestion,
  onChange,
  ground,
  children,
}: ColorFieldProps) {
  const [open, setOpen] = useState(false);
  const place = useFieldPlacement();
  const valueText = value ? value.toUpperCase() : t('page.style.auto');
  const pick = (c: string | null) => {
    if (c !== value) onChange(c);
  };
  const ratio = ground && shown ? contrastRatio(shown, ground) : null;
  const fix = ground && shown && ratio !== null && ratio < 4.5 ? readableOn(shown, ground) : null;
  return (
    <div className="style-field-wrap">
      <Popover
        open={open}
        onOpenChange={(o) => {
          if (o) place.measure();
          setOpen(o);
        }}
      >
        <div className="style-field">
          <span className="style-field-label">{label}</span>
          <PopoverTrigger asChild>
            <button
              ref={place.ref}
              type="button"
              className="style-field-button"
              aria-label={t('page.style.fieldValue', { label, value: valueText })}
            >
              <span
                className={cn('style-dot', !shown && 'style-dot-auto')}
                style={shown ? { background: shown } : undefined}
                aria-hidden
              />
              <span className={cn('truncate', !value && 'text-muted')}>{valueText}</span>
            </button>
          </PopoverTrigger>
        </div>
        <PopoverContent
          {...place.content}
          collisionPadding={12}
          className="w-[264px] p-3"
          aria-label={label}
        >
          <p className="mb-2 px-0.5 text-[12px] font-semibold text-ink">{label}</p>
          <div className="mb-2.5 flex gap-1.5">
            <button
              type="button"
              className="style-chip"
              aria-pressed={value === null}
              onClick={() => pick(null)}
            >
              <span className="style-dot style-dot-auto" aria-hidden />
              {t('page.style.auto')}
            </button>
            {suggestion && (
              <Tip label={suggestion.toUpperCase()}>
                <button
                  type="button"
                  className="style-chip"
                  aria-pressed={value === suggestion}
                  onClick={() => pick(suggestion)}
                >
                  <span className="style-dot" style={{ background: suggestion }} aria-hidden />
                  <Sparkles className="size-3 text-mark" aria-hidden />
                  {t('page.style.suggested')}
                </button>
              </Tip>
            )}
          </div>
          <SwatchGrid colors={swatches} value={value} onPick={pick} label={label} />
          <div className="mt-3 border-t border-line pt-3">
            <CustomColor value={value} onPick={pick} label={t('page.style.custom')} />
          </div>
        </PopoverContent>
      </Popover>
      {fix && ratio !== null && <ContrastWarning ratio={ratio} fix={fix} onFix={() => pick(fix)} />}
      {children}
    </div>
  );
}

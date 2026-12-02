import { Slider as S, Switch as W, ToggleGroup as G } from 'radix-ui';
import { forwardRef, type ComponentPropsWithoutRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px] text-ink transition-colors placeholder:text-muted hover:border-ink/20 focus-visible:border-ink/30 focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

/**
 * A slider (audit #51): `valueText` shows in a bubble over the thumb while it is hovered, focused
 * or dragged (and is its spoken value); `ticks` marks each step on the track. `thumbLabel` names
 * the thumb, the element with role slider (Radix reads its name from the thumb, not the root;
 * WP-10.64's effect controls).
 */
export function Slider({
  className,
  valueText,
  ticks,
  thumbLabel,
  ...props
}: ComponentPropsWithoutRef<typeof S.Root> & {
  valueText?: string;
  ticks?: boolean;
  thumbLabel?: string;
}) {
  const min = props.min ?? 0;
  const max = props.max ?? 100;
  const step = props.step ?? 1;
  const steps = ticks ? Math.floor((max - min) / step) : 0;
  return (
    <S.Root
      className={cn('relative flex h-5 w-full touch-none select-none items-center', className)}
      {...props}
    >
      <S.Track className="relative h-[3px] grow rounded-full bg-line">
        <S.Range className="absolute h-full rounded-full bg-ink" />
      </S.Track>
      {steps > 0 && steps <= 24 && (
        <span aria-hidden className="pointer-events-none absolute inset-x-[7px] top-1/2 h-0">
          {Array.from({ length: steps + 1 }, (_, i) => (
            <span
              key={i}
              data-slider-tick=""
              className="absolute top-[5px] h-[3px] w-px -translate-x-1/2 rounded-full bg-ink/25"
              style={{ left: `${(i / steps) * 100}%` }}
            />
          ))}
        </span>
      )}
      <S.Thumb
        aria-label={thumbLabel}
        aria-valuetext={valueText}
        className="group/thumb relative block size-3.5 rounded-full border border-line bg-surface shadow-[0_1px_3px_rgb(0_0_0/0.18)] transition-transform duration-(--dur-fast) ease-(--ease-out) hover:scale-115 focus-visible:outline-2 focus-visible:outline-accent active:scale-110 motion-reduce:hover:scale-100"
      >
        {valueText !== undefined && (
          <span
            data-slider-value=""
            className="pointer-events-none absolute bottom-full left-1/2 mb-2 -translate-x-1/2 translate-y-0.5 whitespace-nowrap rounded-md bg-ink px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-surface opacity-0 shadow-md transition-[opacity,translate] duration-(--dur-fast) ease-(--ease-out) group-hover/thumb:translate-y-0 group-hover/thumb:opacity-100 group-focus-visible/thumb:translate-y-0 group-focus-visible/thumb:opacity-100 group-active/thumb:translate-y-0 group-active/thumb:opacity-100"
          >
            {valueText}
          </span>
        )}
      </S.Thumb>
    </S.Root>
  );
}

export function Switch({ className, ...props }: ComponentPropsWithoutRef<typeof W.Root>) {
  return (
    <W.Root
      className={cn(
        // 20 px to see, 28 px to hit (the design review, SR 33: targets at least 24 px tall).
        "relative h-5 w-9 shrink-0 rounded-full bg-line transition-colors before:absolute before:-inset-x-1 before:-inset-y-1 before:content-[''] data-[state=checked]:bg-ink",
        className,
      )}
      {...props}
    >
      <W.Thumb className="block size-4 translate-x-0.5 rounded-full bg-surface shadow transition-transform data-[state=checked]:translate-x-[18px]" />
    </W.Root>
  );
}

export function Segmented({ className, ...props }: ComponentPropsWithoutRef<typeof G.Root>) {
  return (
    <G.Root
      className={cn('inline-flex rounded-full bg-ink/5 p-0.5', className)}
      {...(props as ComponentPropsWithoutRef<typeof G.Root>)}
    />
  );
}

export function SegmentedItem({ className, ...props }: ComponentPropsWithoutRef<typeof G.Item>) {
  return (
    <G.Item
      className={cn(
        'inline-flex h-7 min-w-8 items-center justify-center gap-1.5 rounded-full px-2 text-[12px] text-muted transition-[color,background-color,box-shadow,transform] duration-(--dur-fast) ease-(--ease-out) hover:text-ink active:scale-[0.97] motion-reduce:active:scale-100 data-[state=on]:bg-surface data-[state=on]:text-ink data-[state=on]:shadow-[0_1px_2px_rgb(0_0_0/0.1)] [&_svg]:size-[15px]',
        className,
      )}
      {...props}
    />
  );
}

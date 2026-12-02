// shadcn/ui-style primitives over Radix (WP-10.3): one file per control, styled with the tokens in
// styles.css. Every variant presses (R-56); `tactile` is the keycap (07 §3 --key-*) for the
// actions people press most: it sinks a pixel and its shadow turns inward while held, by pointer
// or by keyboard (`data-pressed`, since Enter does not set :active).
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import {
  forwardRef,
  useState,
  type ButtonHTMLAttributes,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { cn } from '@/lib/cn';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13px] font-medium transition-[color,background-color,border-color,box-shadow,transform,filter] duration-(--dur-fast) ease-(--ease-out) active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-ink text-surface hover:bg-ink/85',
        accent: 'bg-accent text-accent-ink hover:bg-accent/90',
        secondary:
          'bg-surface text-ink border border-line shadow-[0_1px_1px_rgb(0_0_0/0.03)] hover:border-ink/20',
        ghost: 'text-ink hover:bg-ink/6 active:bg-ink/8',
        soft: 'bg-ink/5 text-ink hover:bg-ink/9',
        danger: 'bg-danger text-white hover:bg-danger/90',
        tactile:
          'bg-(--key-bg) text-ink shadow-(--key-shadow) hover:brightness-[1.03] active:scale-100 active:translate-y-px active:shadow-(--key-shadow-pressed) data-[pressed]:translate-y-px data-[pressed]:shadow-(--key-shadow-pressed) motion-reduce:active:translate-y-0 motion-reduce:data-[pressed]:translate-y-0',
      },
      size: {
        sm: 'h-7 px-2.5',
        md: 'h-8 px-3',
        lg: 'h-10 px-4 text-sm',
        icon: 'size-8',
        iconSm: 'size-7',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const PRESS_KEYS = new Set([' ', 'Enter']);

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild,
      onPointerDown,
      onPointerUp,
      onPointerLeave,
      onPointerCancel,
      onKeyDown,
      onKeyUp,
      onBlur,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot.Root : 'button';
    const [pressed, setPressed] = useState(false);
    const keycap = variant === 'tactile';
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        data-pressed={keycap && pressed ? '' : undefined}
        onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
          if (keycap && e.button === 0) setPressed(true);
          onPointerDown?.(e);
        }}
        onPointerUp={(e: PointerEvent<HTMLButtonElement>) => {
          setPressed(false);
          onPointerUp?.(e);
        }}
        onPointerLeave={(e: PointerEvent<HTMLButtonElement>) => {
          setPressed(false);
          onPointerLeave?.(e);
        }}
        onPointerCancel={(e: PointerEvent<HTMLButtonElement>) => {
          setPressed(false);
          onPointerCancel?.(e);
        }}
        onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
          if (keycap && PRESS_KEYS.has(e.key) && !e.repeat) setPressed(true);
          onKeyDown?.(e);
        }}
        onKeyUp={(e: KeyboardEvent<HTMLButtonElement>) => {
          if (PRESS_KEYS.has(e.key)) setPressed(false);
          onKeyUp?.(e);
        }}
        onBlur={(e: FocusEvent<HTMLButtonElement>) => {
          setPressed(false);
          onBlur?.(e);
        }}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

// The look of a container of a collection page in one button (WP-10.15; the review of 2026-11-07:
// "Row toolbar on phone ... one Layout button that opens a sheet"). Where a row's header is
// narrow (a phone, a styled page, the inspector open) its toolbar folds into this button: it
// shows the layout in use and opens a panel with every layout, the size and the other switches.
// On a wide header the layout is one "Layout ▾" picker (LayoutPicker, audit #31), not a row of
// eight icons.
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { layoutHasSize, ROW_SIZES, type RowLayout } from '@/core/page/layouts';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Segmented, SegmentedItem, Slider } from '@/ui/kit/controls';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/ui/kit/menu';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { LAYOUT_ICONS } from '../inspector/inserts';

/** One "Layout ▾" button: the layout in use, opening the list of layouts by name. */
export function LayoutPicker({
  layouts,
  value,
  onLayout,
  label,
}: {
  layouts: readonly RowLayout[];
  value: RowLayout;
  onLayout(layout: RowLayout): void;
  /** What it sets ("Row layout"). */
  label: string;
}) {
  const Icon = LAYOUT_ICONS[value];
  return (
    <Menu>
      <Tip label={label}>
        <MenuTrigger asChild>
          <button
            type="button"
            className={cn('page-look-button', pressable)}
            aria-label={t('page.look.button', {
              layout: t(`page.layout.${value}`),
              options: label,
            })}
            data-layout-picker=""
          >
            <Icon className="size-[15px]" aria-hidden />
            <span className="truncate">{t(`page.layout.${value}`)}</span>
            <ChevronDown className="size-3.5 opacity-60" aria-hidden />
          </button>
        </MenuTrigger>
      </Tip>
      <MenuContent align="end" collisionPadding={8} aria-label={label}>
        <MenuRadioGroup value={value} onValueChange={(v) => onLayout(v as RowLayout)}>
          {layouts.map((l) => {
            const Choice = LAYOUT_ICONS[l];
            return (
              <MenuRadioItem key={l} value={l} icon={<Choice />}>
                {t(`page.layout.${l}`)}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

export function LayoutChoices({
  layouts,
  value,
  onLayout,
  label,
  className,
  labelled = false,
}: {
  layouts: readonly RowLayout[];
  value: RowLayout;
  onLayout(layout: RowLayout): void;
  label: string;
  className?: string;
  /** Each choice with its name beside its icon (the folded panel). */
  labelled?: boolean;
}) {
  return (
    <Segmented
      type="single"
      value={layouts.includes(value) ? value : ''}
      onValueChange={(v) => v && onLayout(v as RowLayout)}
      aria-label={label}
      className={className}
    >
      {layouts.map((l) => {
        const Icon = LAYOUT_ICONS[l];
        const choice = (
          <SegmentedItem
            key={l}
            value={l}
            aria-label={t(`page.layout.${l}`)}
            className={cn(pressable, labelled && 'h-8 justify-start px-2.5')}
          >
            <Icon />
            {labelled && <span className="truncate">{t(`page.layout.${l}`)}</span>}
          </SegmentedItem>
        );
        return labelled ? (
          choice
        ) : (
          <Tip key={l} label={t(`page.layout.${l}`)}>
            {choice}
          </Tip>
        );
      })}
    </Segmented>
  );
}

export function SizeSlider({
  value,
  label,
  onValueChange,
  onValueCommit,
  className,
}: {
  value: number;
  label: string;
  onValueChange(v: number): void;
  onValueCommit?(v: number): void;
  className?: string;
}) {
  return (
    <Slider
      aria-label={label}
      min={0}
      max={ROW_SIZES - 1}
      step={1}
      value={[value]}
      onValueChange={([v]) => onValueChange(v)}
      onValueCommit={onValueCommit ? ([v]) => onValueCommit(v) : undefined}
      className={className}
    />
  );
}

/** The folded toolbar: the layout in use, opening every option; `extra` stays beside it. */
export function LookButton({
  layout,
  label,
  layoutLabel,
  layouts,
  onLayout,
  size,
  onSize,
  onSizeCommit,
  children,
  extra,
}: {
  layout: RowLayout;
  /** The button's name: the container's options. */
  label: string;
  layoutLabel: string;
  layouts: readonly RowLayout[];
  onLayout(layout: RowLayout): void;
  size: number;
  onSize(v: number): void;
  onSizeCommit?(v: number): void;
  /** More options under the size (captions, tile shape). */
  children?: ReactNode;
  /** Controls beside the button (a smart row's rule). */
  extra?: ReactNode;
}) {
  const Icon = LAYOUT_ICONS[layout];
  // The name starts with the layout the button shows (WCAG 2.5.3), then says what it opens.
  const name = t('page.look.button', { layout: t(`page.layout.${layout}`), options: label });
  return (
    <div className="page-row-tools page-row-tools-compact">
      <Popover>
        <Tip label={label}>
          <PopoverTrigger asChild>
            <button type="button" className={cn('page-look-button', pressable)} aria-label={name}>
              <Icon className="size-[15px]" aria-hidden />
              <span className="truncate">{t(`page.layout.${layout}`)}</span>
              <ChevronDown className="size-3.5 opacity-60" aria-hidden />
            </button>
          </PopoverTrigger>
        </Tip>
        <PopoverContent
          align="end"
          collisionPadding={16}
          className="w-[min(340px,calc(100vw-32px))] space-y-4 p-3.5"
        >
          <div className="space-y-2">
            <div className="page-look-label">{layoutLabel}</div>
            <LayoutChoices
              layouts={layouts}
              value={layout}
              onLayout={onLayout}
              label={layoutLabel}
              labelled
              className="grid w-full grid-cols-2 gap-0.5 rounded-xl"
            />
          </div>
          {layoutHasSize(layout) && (
            <div className="flex items-center gap-3">
              <span className="page-look-label w-16 shrink-0">{t('page.row.size')}</span>
              <SizeSlider
                value={size}
                label={t('page.row.size')}
                onValueChange={onSize}
                onValueCommit={onSizeCommit}
              />
            </div>
          )}
          {children}
        </PopoverContent>
      </Popover>
      {extra}
    </div>
  );
}

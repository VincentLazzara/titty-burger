// A row of items on a collection page (WP-10.15, ADR-0013 §3 `row`; the user, 2026-11-07: "we can
// add header to row, subtitle, change their layout from 1 row, 2 rows, gallery, bento, film
// strip, etc."). Its header holds the title, the subtitle and the count, and is a drop zone (items
// dropped on it go last). Under the pointer a toolbar sets the layout, the size, captions, the
// shape of the tiles and a rule: a smart row fills itself with the collection's items that match
// the rule's chips, as the search bar would find them. The title keeps its own width: where the
// header is narrow the toolbar goes under it, or folds into one "Row options" button. A new
// subtitle stays on show while it saves, and with its text when the save fails. The toolbar and
// "Add a subtitle" show on the header under the pointer or the focus only, in space the header
// keeps for them, and an untitled row shows no placeholder at rest (audit #31, #37). An empty
// untitled row is one slim drop line until the pointer or the focus comes to it (audit #35).
import { useDroppable } from '@dnd-kit/core';
import { Captions, Check, Proportions, Sparkles, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import {
  layoutHasSize,
  ROW_ASPECTS,
  ROW_LAYOUTS,
  ROW_SIZES,
  type RowAspect,
  type RowLayout,
} from '@/core/page/layouts';
import { ruleChips } from '@/core/page/model';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Input } from '@/ui/kit/controls';
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from '@/ui/kit/menu';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { usePage } from '../context';
import { dndId, useDragState } from '../dnd/state';
import { InlineText } from '../InlineText';
import { CAPTIONED } from '../items/geometry';
import { ItemField } from '../items/ItemField';
import { LayoutPicker, LookButton, SizeSlider } from '../items/LookControls';
import { useToolbarFit } from '../items/toolbar_fit';
import { parseRule } from '../rules';
import type { BlockProps } from './registry';

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback;

export interface RowLook {
  title: string;
  subtitle: string;
  layout: RowLayout;
  size: number;
  aspect: RowAspect;
  captions: boolean;
  rule: string[] | null;
}

/** A row's props as shown; invalid values fall back to the defaults. */
export function rowLook(props: Record<string, unknown>): RowLook {
  const size =
    typeof props.size === 'number' && Number.isInteger(props.size)
      ? Math.min(ROW_SIZES - 1, Math.max(0, props.size))
      : 2;
  return {
    title: typeof props.title === 'string' ? props.title : '',
    subtitle: typeof props.subtitle === 'string' ? props.subtitle : '',
    layout: oneOf(ROW_LAYOUTS, props.layout, 'row'),
    size,
    aspect: oneOf(ROW_ASPECTS, props.aspect, 'natural'),
    captions: props.captions === true,
    rule: ruleChips(props),
  };
}

export function RowBlock({ block }: BlockProps) {
  const ctx = usePage();
  const { run } = ctx;
  const look = rowLook(block.props);
  const container = ctx.containers.find((c) => c.id === block.id) ?? {
    id: block.id,
    block,
    items: [],
  };
  const drag = useDragState();
  const header = useDroppable({
    id: dndId.header(block.id),
    data: { type: 'header', row: block.id },
  });
  const [subtitleOpen, setSubtitleOpen] = useState(false);
  // A subtitle being saved keeps its field (and its text) until the page has it.
  const savingSubtitle = useRef(false);
  const headerEl = useRef<HTMLElement | null>(null);
  useToolbarFit(headerEl);
  // One callback for the page's life: a new one each render would detach and attach the drop
  // zone's node every render (dnd-kit's setNodeRef is stable).
  const dropHeader = header.setNodeRef;
  const headerRef = useCallback(
    (el: HTMLElement | null) => {
      headerEl.current = el;
      dropHeader(el);
    },
    [dropHeader],
  );
  const fresh = ctx.fresh === block.id;
  const set = (patch: Record<string, unknown>, coalesce = false) =>
    void run((ed) => ed.updateBlock(block.id, patch, { coalesce }));
  const saveSubtitle = (v: string) => {
    savingSubtitle.current = true;
    void run(async (ed) => {
      await ed.updateBlock(block.id, { subtitle: v || null }, { coalesce: false });
      return true;
    })
      .then(
        (ok) =>
          ok === true &&
          ctx.whenPage((p) => (p.byId.get(block.id)?.props.subtitle ?? '') === v, 1500),
      )
      .then((shown) => {
        savingSubtitle.current = false;
        // A failed save keeps the field with the text typed, to try again.
        if (shown) setSubtitleOpen(false);
      });
  };
  const name = look.title || t('page.row.untitled');
  const showSubtitle = Boolean(look.subtitle) || subtitleOpen;
  const dropping = drag.active?.type === 'item' && drag.zone === dndId.header(block.id);
  // Nothing to show yet: no name, no subtitle, no rule and no items.
  const slim = !look.title && !showSubtitle && !look.rule && container.items.length === 0 && !fresh;

  return (
    <section
      data-block-kind="row"
      data-layout={look.layout}
      data-smart={look.rule ? '' : undefined}
      data-slim={slim ? '' : undefined}
      aria-label={name}
      className="page-row group/row"
    >
      <header ref={headerRef} data-over={dropping ? '' : undefined} className="page-row-header">
        <div className="page-row-heading">
          <div className="page-row-title-line flex min-w-0 items-baseline gap-2.5">
            <InlineText
              value={look.title}
              placeholder={t('page.row.untitled')}
              aria-label={t('page.row.title')}
              autoFocus={fresh}
              onFocus={() => fresh && ctx.clearFresh()}
              onCommit={(v) => set({ title: v || null })}
              className="page-row-title"
              wrapClassName="min-w-0"
              maxLength={120}
            />
            <span className="page-count tabular-nums">{container.items.length}</span>
            {look.rule && (
              <span className="page-smart-badge">
                <Sparkles className="size-3" aria-hidden />
                {t('page.row.smart')}
              </span>
            )}
            {!showSubtitle && (
              <button
                type="button"
                className="page-ghost-button"
                onClick={() => setSubtitleOpen(true)}
              >
                {t('page.row.addSubtitle')}
              </button>
            )}
          </div>
          {showSubtitle && (
            <InlineText
              value={look.subtitle}
              placeholder={t('page.row.subtitlePlaceholder')}
              aria-label={t('page.row.subtitle')}
              autoFocus={subtitleOpen && !look.subtitle}
              onBlur={() => !savingSubtitle.current && setSubtitleOpen(false)}
              onCommit={saveSubtitle}
              className="page-row-subtitle"
              wrapClassName="page-row-subtitle-wrap mt-0.5"
              maxLength={240}
            />
          )}
        </div>
        <RowToolbar look={look} set={set} />
        {dropping && (
          <span className="page-row-drop-hint" aria-hidden>
            {t('page.row.dropLast')}
          </span>
        )}
      </header>
      <ItemField
        container={container}
        look={look}
        label={name}
        empty={
          <span className="page-empty-hint">
            <span className="text-[13.5px] font-medium text-ink/75">
              {look.rule ? t('page.row.smartEmpty') : t('page.row.empty')}
            </span>
            <span className="text-[12px] text-muted">
              {look.rule ? t('page.row.smartEmptyHint') : t('page.row.emptyHint')}
            </span>
          </span>
        }
      />
    </section>
  );
}

const ASPECT_KEYS: Record<RowAspect, string> = {
  natural: 'page.aspect.natural',
  square: 'page.aspect.square',
  portrait: 'page.aspect.portrait',
  landscape: 'page.aspect.landscape',
};

function RowToolbar({
  look,
  set,
}: {
  look: RowLook;
  set(patch: Record<string, unknown>, coalesce?: boolean): void;
}) {
  // A list and a stack show no caption under their cards: the switch is off there.
  const captioned = CAPTIONED.has(look.layout) || look.layout === 'bento';
  const rule = <RuleButton rule={look.rule} onRule={(r) => set({ rule: r })} />;
  return (
    <>
      <div
        className="page-row-tools page-row-tools-full"
        role="toolbar"
        aria-label={t('page.row.toolbar')}
      >
        <LayoutPicker
          layouts={ROW_LAYOUTS}
          value={look.layout}
          onLayout={(layout) => set({ layout })}
          label={t('page.row.layout')}
        />
        {layoutHasSize(look.layout) && (
          <div className="flex w-20 items-center">
            <SizeSlider
              value={look.size}
              label={t('page.row.size')}
              onValueChange={(v) => set({ size: v }, true)}
            />
          </div>
        )}
        <Tip label={look.captions ? t('page.row.captionsOff') : t('page.row.captionsOn')}>
          <Button
            size="iconSm"
            variant="ghost"
            aria-pressed={look.captions && captioned}
            aria-label={t('page.row.captions')}
            disabled={!captioned}
            onClick={() => set({ captions: !look.captions })}
            className={cn('rounded-full', look.captions && captioned && 'bg-ink/8 text-ink')}
          >
            <Captions />
          </Button>
        </Tip>
        <Menu>
          <Tip label={t('page.row.aspect')}>
            <MenuTrigger asChild>
              <Button
                size="iconSm"
                variant="ghost"
                aria-label={t('page.row.aspect')}
                className="rounded-full"
              >
                <Proportions />
              </Button>
            </MenuTrigger>
          </Tip>
          <MenuContent align="end">
            {ROW_ASPECTS.map((a) => (
              <MenuCheckboxItem
                key={a}
                checked={look.aspect === a}
                onCheckedChange={() => set({ aspect: a === 'natural' ? null : a })}
              >
                {t(ASPECT_KEYS[a])}
              </MenuCheckboxItem>
            ))}
          </MenuContent>
        </Menu>
        {rule}
      </div>
      <LookButton
        layout={look.layout}
        label={t('page.row.toolbar')}
        layoutLabel={t('page.row.layout')}
        layouts={ROW_LAYOUTS}
        onLayout={(layout) => set({ layout })}
        size={look.size}
        onSize={(v) => set({ size: v }, true)}
        extra={rule}
      >
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={look.captions && captioned}
          disabled={!captioned}
          onClick={() => set({ captions: !look.captions })}
          className={cn(
            'w-full justify-start rounded-lg',
            look.captions && captioned && 'bg-ink/8 text-ink',
          )}
        >
          <Captions />
          {t('page.row.captions')}
        </Button>
        <div className="space-y-2">
          <div className="page-look-label">{t('page.row.aspect')}</div>
          <div className="grid grid-cols-2 gap-1">
            {ROW_ASPECTS.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={look.aspect === a}
                className="page-look-choice"
                onClick={() => set({ aspect: a === 'natural' ? null : a })}
              >
                {t(ASPECT_KEYS[a])}
              </button>
            ))}
          </div>
        </div>
      </LookButton>
    </>
  );
}

function RuleButton({
  rule,
  onRule,
}: {
  rule: string[] | null;
  onRule(rule: string[] | null): void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const { calendar } = useApp();
  const chips = parseRule(text, calendar);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setText((rule ?? []).join(' '));
      }}
    >
      <Tip label={t('page.rule.title')}>
        <PopoverTrigger asChild>
          <Button
            size="iconSm"
            variant="ghost"
            aria-label={t('page.rule.title')}
            aria-pressed={Boolean(rule)}
            className={cn('rounded-full', rule && 'bg-accent/12 text-accent')}
          >
            <Sparkles />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="w-[320px] space-y-3">
        <div>
          <h3 className="text-[13px] font-semibold">{t('page.rule.title')}</h3>
          <p className="mt-0.5 text-[12px] leading-snug text-muted">{t('page.rule.lead')}</p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onRule(chips.length ? chips : null);
            setOpen(false);
          }}
          className="space-y-3"
        >
          <Input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('page.rule.placeholder')}
            aria-label={t('page.rule.title')}
          />
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {chips.map((c, i) => (
                <span
                  key={`${c}-${i}`}
                  className="inline-flex items-center rounded-full bg-ink/6 px-2 py-0.5 text-[12px] text-ink"
                >
                  {c}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            {rule ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onRule(null);
                  setOpen(false);
                }}
              >
                <X />
                {t('page.rule.clear')}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" size="sm" variant="primary">
              <Check />
              {t('page.rule.save')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

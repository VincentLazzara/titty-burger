// The title style editor (WP-10.73, 2026-11-22; the redesign of WP-10.72's mockup E after the
// design critique and the "Title style editor UI inspiration" report: "Shrink the looks, tab the
// rest"). The "Aa" button at the end of a collection page's title opens it, as a pop-over on a
// wide window and a bottom sheet on a phone. The real title is the preview: the panel names the
// style and adjusts it.
//
// Top to bottom: a header (the look's name, "Edited" with Revert once it was adjusted, Remove);
// the eight looks as small tiles, each its own name set in that look (hover or focus previews it
// on the title; a click applies it); then four tabs. Type: size (S/M/L/XL) and Fit for long
// names, the faces in a grid, weight and spacing, case and italic. Colour: Solid or Gradient,
// swatches and a custom colour, Sanzo Wada's combinations (one colour each in Solid, blends in
// Gradient), and the contrast on the page with a Fix. Effect: tiles that show each effect and
// one strength slider. Motion: tiles that play each intro on hover, and Replay on the title.
//
// Every change writes at once through the page editor (so ⌘Z undoes it); a slider shows its
// value on the title while it is dragged and writes when let go. Size and Fit are layout, not
// part of a look: a look pick keeps them and changing them does not mark the look edited.
import { Dialog as D, Tabs } from 'radix-ui';
import { Check, Eraser, Pipette, Plus, Repeat2, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  TITLE_AMOUNT,
  TITLE_EFFECTS,
  TITLE_INTROS,
  TITLE_SIZES,
  TITLE_TRACKING,
  TITLE_WEIGHT,
  type TitleCase,
  type TitleEffect,
  type TitleStyle,
} from '@/core/page/identity_props';
import type { PageFont } from '@/core/page/style';
import { colorName, PAIR_CONTRAST, titleCombos, useWada, type WadaCombo } from '@/data/wada';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Slider, Switch } from '@/ui/kit/controls';
import { Popover, PopoverContent, PopoverTrigger, Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { ensureTitleFont, TITLE_FONTS, titleFont } from '@/ui/look/title_fonts';
import {
  adjustable,
  baseTitleStyle,
  edit,
  editColor,
  fixContrast,
  gradientCss,
  isEdited,
  lookStyle,
  onGround,
  pickLook,
  TITLE_LOOKS,
  TITLE_SWATCHES,
  titleCss,
  titleLook,
  titlePaint,
  titleRatio,
} from './title_looks';

export interface TitleStyleEditorProps {
  /** The collection's name. */
  name: string;
  /** The title style shown now (null: none). */
  stored: TitleStyle | null;
  /** The page's ground (`#rrggbb`) the title sits on. */
  ground: string;
  /** The page's font: where the controls start on a title with no style. */
  pageFont: PageFont;
  /** A style to show on the title for now (a slider dragged, a look hovered); undefined: done. */
  onPreview(style: TitleStyle | null | undefined): void;
  /** Writes the title style (null removes it). */
  onWrite(style: TitleStyle | null): void;
  /** Plays the title's intro again. */
  onReplay?(): void;
}

const PHONE = '(max-width: 600px)';

function usePhone(): boolean {
  const [phone, setPhone] = useState(
    () => typeof matchMedia === 'function' && matchMedia(PHONE).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(PHONE);
    const on = () => setPhone(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return phone;
}

/** The "Aa" button after the title, and the editor it opens. */
export function TitleStyleButton(props: TitleStyleEditorProps) {
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const trigger = (
    <button
      type="button"
      className={cn('ts-aa', pressable)}
      aria-label={t('titleStyle.button')}
      data-title-style-button=""
      data-active={props.stored ? '' : undefined}
    >
      <span aria-hidden>{t('titleStyle.sample')}</span>
    </button>
  );
  if (phone) {
    return (
      <D.Root open={open} onOpenChange={setOpen}>
        <D.Trigger asChild>{trigger}</D.Trigger>
        <D.Portal>
          <D.Overlay className="ts-sheet-scrim" />
          <D.Content className="ts-sheet" aria-describedby={undefined} data-title-style-panel="">
            <span className="ts-grabber" aria-hidden />
            <TitleStyleEditor
              {...props}
              phone
              heading={<D.Title className="ts-cap">{t('titleStyle.button')}</D.Title>}
              close={
                <D.Close
                  className={cn('ts-icon-btn', pressable)}
                  aria-label={t('titleStyle.close')}
                >
                  <X aria-hidden />
                </D.Close>
              }
            />
          </D.Content>
        </D.Portal>
      </D.Root>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={t('titleStyle.button')}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      </Tip>
      <PopoverContent
        align="start"
        side="bottom"
        collisionPadding={12}
        className="ts-pop flex max-h-[min(760px,var(--radix-popover-content-available-height))] w-[min(400px,calc(100vw-24px))] flex-col p-0"
        aria-label={t('titleStyle.button')}
        data-title-style-panel=""
      >
        <TitleStyleEditor
          {...props}
          heading={<span className="ts-cap">{t('titleStyle.button')}</span>}
        />
      </PopoverContent>
    </Popover>
  );
}

type Tab = 'type' | 'color' | 'effect' | 'motion';
const TABS: readonly Tab[] = ['type', 'color', 'effect', 'motion'];
/** The tab the editor last showed in this tab session: it opens there again. */
let lastTab: Tab = 'type';

/** A tile's caption on the page's ground: 4.5:1 or more on light and on dark grounds. */
const TILE_INK = ['#4a433c', '#c9bfb1'] as const;
const CASES: readonly TitleCase[] = ['none', 'upper', 'lower'];
const COMBO_PAGE = 10;

/** Picks made with a slider: shown on the title while dragged, written when let go. */
type Dragged = Partial<Pick<TitleStyle, 'weight' | 'tracking' | 'amount'>>;

/** The editor: header, looks and the four tabs. */
export function TitleStyleEditor({
  stored: shown,
  ground,
  pageFont,
  onPreview,
  onWrite,
  onReplay,
  phone = false,
  heading,
  close,
}: TitleStyleEditorProps & { phone?: boolean; heading?: ReactNode; close?: ReactNode }) {
  // While a look is hovered the title (and so `shown`) is that look: the editor keeps showing
  // the style as it was (pressed tile, header, contrast) until the pointer leaves or clicks.
  const [held, setHeld] = useState<{ style: TitleStyle | null } | null>(null);
  const stored = held ? held.style : shown;
  const cur = useMemo(() => adjustable(stored, pageFont, ground), [stored, pageFont, ground]);
  /** A change of the style (marks a look edited). */
  const set = (patch: Partial<TitleStyle>) => onWrite(edit(cur, patch));
  /** A change of the layout (size, fit): the look stays as it was. */
  const layout = (patch: Partial<TitleStyle>) =>
    onWrite({ ...(stored ?? baseTitleStyle(pageFont)), ...patch });

  const [drag, setDrag] = useState<Dragged>({});
  const dragging = useRef(false);
  const dragTo = (patch: Dragged) => {
    dragging.current = true;
    setDrag(patch);
    onPreview(edit(cur, patch));
  };
  // Radix calls onValueCommit before the last onValueChange on a key press: write after both.
  const commit = (patch: Dragged) => {
    setTimeout(() => {
      dragging.current = false;
      setDrag({});
      onPreview(undefined);
      set(patch);
    }, 0);
  };
  // A drag let go where it started has no commit (Radix commits only a change): put the title
  // back. After commit's own timer, so a real change is written first.
  const settle = () => {
    setTimeout(() => {
      if (!dragging.current) return;
      dragging.current = false;
      setDrag({});
      onPreview(undefined);
    }, 20);
  };

  const [tab, setTab] = useState<Tab>(lastTab);
  const look = titleLook(stored?.look);
  const edited = isEdited(stored);

  // A look hovered shows on the title; a click applies it (the write then shows it), leaving
  // puts the title back.
  const trying = useRef<string | null>(null);
  const preview = useRef(onPreview);
  preview.current = onPreview;
  const tryLook = (id: string | null) => {
    if (phone) return;
    if (id) {
      if (!trying.current) setHeld({ style: stored });
      trying.current = id;
      onPreview(pickLook(titleLook(id)!, ground, stored));
    } else if (trying.current) {
      trying.current = null;
      setHeld(null);
      onPreview(undefined);
    }
  };
  const applyLook = (id: string) => {
    trying.current = null;
    setHeld(null);
    onWrite(pickLook(titleLook(id)!, ground, stored));
  };
  // Closed while a look is hovered or a slider is held: the title goes back to what is stored.
  useEffect(
    () => () => {
      if (trying.current || dragging.current) preview.current(undefined);
    },
    [],
  );

  // The looks' faces, so each tile draws in its own.
  useEffect(() => {
    for (const l of TITLE_LOOKS) void ensureTitleFont(l.type.font, { weight: l.type.weight });
  }, []);

  return (
    <div className="ts-panel" data-phone={phone ? '' : undefined}>
      <div className="ts-head">
        <div className="ts-head-text">
          {heading}
          <div className="ts-head-line">
            <span className="ts-look-title" data-title-style-name="">
              {look
                ? t(`titleStyle.look.${look.id}`)
                : stored
                  ? t('titleStyle.custom')
                  : t('titleStyle.none')}
            </span>
            {edited && look && (
              <>
                <span className="ts-pill" data-title-style-edited="">
                  {t('titleStyle.edited')}
                </span>
                <button
                  type="button"
                  className={cn('ts-link-btn', pressable)}
                  onClick={() => applyLook(look.id)}
                  data-title-style-revert=""
                >
                  {t('titleStyle.revert', { look: t(`titleStyle.lookShort.${look.id}`) })}
                </button>
              </>
            )}
          </div>
        </div>
        <Tip label={t('titleStyle.remove')}>
          <button
            type="button"
            className={cn('ts-icon-btn', pressable)}
            aria-label={t('titleStyle.remove')}
            disabled={!stored}
            onClick={() => onWrite(null)}
            data-title-style-reset=""
          >
            <Eraser aria-hidden />
          </button>
        </Tip>
        {close}
      </div>

      <div className="ts-scroll">
        <section className="ts-looks-wrap" aria-label={t('titleStyle.looks')}>
          <div className="ts-row-head">
            <h3 className="ts-cap">{t('titleStyle.looks')}</h3>
            <span className="ts-hint">
              {phone ? t('titleStyle.looksHintPhone') : t('titleStyle.looksHint')}
            </span>
          </div>
          <div className="ts-looks">
            {TITLE_LOOKS.map((l) => {
              const s = lookStyle(l, ground);
              const css = titleCss(s, titlePaint(s, ground), 'page');
              const tracking = Math.min(s.tracking ?? 0, 8);
              return (
                <button
                  key={l.id}
                  type="button"
                  className={cn('ts-look', pressable)}
                  aria-pressed={stored?.look === l.id}
                  aria-label={t(`titleStyle.look.${l.id}`)}
                  data-look={l.id}
                  data-edited={stored?.look === l.id && edited ? '' : undefined}
                  style={{ background: ground }}
                  onClick={() => applyLook(l.id)}
                  onPointerEnter={(e) => e.pointerType === 'mouse' && tryLook(l.id)}
                  onPointerLeave={() => tryLook(null)}
                >
                  <span
                    className="ts-look-sample ts-styled"
                    aria-hidden
                    data-title-styled=""
                    data-paint={css['data-paint']}
                    data-effect={css['data-effect']}
                    style={{ ...css.style, letterSpacing: `${tracking / 100}em` }}
                  >
                    {t(`titleStyle.lookShort.${l.id}`)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <Tabs.Root
          value={tab}
          onValueChange={(v) => {
            lastTab = v as Tab;
            setTab(v as Tab);
          }}
          className="ts-tabs-root"
        >
          <Tabs.List className="ts-tabs" aria-label={t('titleStyle.sections')}>
            {TABS.map((v) => (
              <Tabs.Trigger key={v} value={v} className="ts-tab" data-tab={v}>
                {t(`titleStyle.tab.${v}`)}
              </Tabs.Trigger>
            ))}
          </Tabs.List>

          <Tabs.Content value="type" className="ts-pane">
            <TypePane
              cur={cur}
              stored={stored}
              drag={drag}
              set={set}
              layout={layout}
              dragTo={dragTo}
              commit={commit}
              settle={settle}
            />
          </Tabs.Content>
          <Tabs.Content value="color" className="ts-pane">
            <ColorPane cur={cur} stored={stored} ground={ground} set={set} onWrite={onWrite} />
          </Tabs.Content>
          <Tabs.Content value="effect" className="ts-pane">
            <EffectPane
              cur={cur}
              ground={ground}
              drag={drag}
              set={set}
              dragTo={dragTo}
              commit={commit}
              settle={settle}
            />
          </Tabs.Content>
          <Tabs.Content value="motion" className="ts-pane">
            <MotionPane cur={cur} ground={ground} set={set} onReplay={onReplay} />
          </Tabs.Content>
        </Tabs.Root>
      </div>
    </div>
  );
}

/** A row of buttons, one pressed (a segmented control). */
function Seg<T extends string>({
  label,
  values,
  value,
  text,
  aria,
  onPick,
  className,
}: {
  label: string;
  values: readonly T[];
  value: T | null;
  text(v: T): ReactNode;
  aria?(v: T): string;
  onPick(v: T): void;
  className?: string;
}) {
  return (
    <div className={cn('ts-seg', className)} role="group" aria-label={label}>
      {values.map((v) => (
        <button
          key={v}
          type="button"
          className="ts-seg-btn"
          aria-pressed={v === value}
          aria-label={aria?.(v)}
          data-value={v}
          onClick={() => onPick(v)}
        >
          {text(v)}
        </button>
      ))}
    </div>
  );
}

interface PaneProps {
  cur: TitleStyle;
  set(patch: Partial<TitleStyle>): void;
}

// -- Type -----------------------------------------------------------------------------------------

function TypePane({
  cur,
  stored,
  drag,
  set,
  layout,
  dragTo,
  commit,
  settle,
}: PaneProps & {
  stored: TitleStyle | null;
  drag: Dragged;
  layout(patch: Partial<TitleStyle>): void;
  dragTo(patch: Dragged): void;
  commit(patch: Dragged): void;
  settle(): void;
}) {
  const weight = drag.weight ?? cur.weight ?? 500;
  const tracking = drag.tracking ?? cur.tracking ?? 0;
  return (
    <>
      <div className="ts-size-row">
        <div className="ts-group">
          <span className="ts-label">{t('titleStyle.size')}</span>
          <Seg
            label={t('titleStyle.size')}
            values={TITLE_SIZES}
            value={stored ? (stored.size ?? 'm') : null}
            text={(v) => <span aria-hidden>{t(`titleStyle.size.${v}`)}</span>}
            aria={(v) => t(`titleStyle.sizeLabel.${v}`)}
            onPick={(size) => layout({ size })}
          />
        </div>
        <label className="ts-fit">
          <Switch
            checked={stored ? stored.fit !== false : true}
            onCheckedChange={(fit) => layout({ fit })}
            aria-label={t('titleStyle.fit')}
            data-title-style-fit=""
          />
          <span className="ts-fit-text" aria-hidden>
            <span>{t('titleStyle.fit')}</span>
            <span className="ts-hint">{t('titleStyle.fitHint')}</span>
          </span>
        </label>
      </div>

      <div className="ts-group">
        <div className="ts-row-head">
          <span className="ts-label">{t('titleStyle.font')}</span>
          <span className="ts-value">{titleFont(cur.font)?.label}</span>
        </div>
        <FontGrid value={cur.font ?? null} onPick={(f) => set({ font: f })} />
      </div>

      <div className="ts-sliders">
        <label className="ts-group">
          <span className="ts-row-head">
            <span className="ts-label">{t('titleStyle.weight')}</span>
            <span className="ts-value">{weight}</span>
          </span>
          <Slider
            min={TITLE_WEIGHT.min}
            max={TITLE_WEIGHT.max}
            step={TITLE_WEIGHT.step}
            value={[weight]}
            onValueChange={([v]) => dragTo({ weight: v })}
            onValueCommit={([v]) => commit({ weight: v })}
            onPointerUp={settle}
            thumbLabel={t('titleStyle.weight')}
            valueText={String(weight)}
          />
        </label>
        <label className="ts-group">
          <span className="ts-row-head">
            <span className="ts-label">{t('titleStyle.tracking')}</span>
            <span className="ts-value">{tracking > 0 ? `+${tracking}` : tracking}</span>
          </span>
          <Slider
            min={TITLE_TRACKING.min}
            max={TITLE_TRACKING.max}
            step={1}
            value={[tracking]}
            onValueChange={([v]) => dragTo({ tracking: v })}
            onValueCommit={([v]) => commit({ tracking: v })}
            onPointerUp={settle}
            thumbLabel={t('titleStyle.tracking')}
            valueText={String(tracking)}
          />
        </label>
      </div>

      <div className="ts-case-row">
        <Seg
          label={t('titleStyle.case')}
          values={CASES}
          value={cur.case ?? 'none'}
          text={(v) => <span aria-hidden>{t(`titleStyle.case.${v}`)}</span>}
          aria={(v) => t(`titleStyle.caseLabel.${v}`)}
          onPick={(c) => set({ case: c })}
        />
        <span className="ts-divider" aria-hidden />
        <button
          type="button"
          className="ts-toggle"
          aria-pressed={cur.italic === true}
          onClick={() => set({ italic: !cur.italic })}
          data-title-style-italic=""
        >
          <span className="ts-italic-mark" aria-hidden>
            {t('titleStyle.italicMark')}
          </span>
          {t('titleStyle.italic')}
        </button>
      </div>
    </>
  );
}

/** The faces, each in its own (loaded the first time its button is in view). */
function FontGrid({
  value,
  onPick,
}: {
  value: string | null;
  onPick(id: TitleStyle['font']): void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>('[data-font-row]')];
    const load = (row: HTMLElement) => void ensureTitleFont(row.dataset.fontRow);
    if (typeof IntersectionObserver !== 'function') {
      rows.forEach(load);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        load(e.target as HTMLElement);
        io.unobserve(e.target);
      }
    });
    rows.forEach((r) => io.observe(r));
    return () => io.disconnect();
  }, []);
  return (
    <div ref={grid} className="ts-fonts" role="group" aria-label={t('titleStyle.font')}>
      {TITLE_FONTS.map((f) => (
        <button
          key={f.id}
          type="button"
          className="ts-font"
          data-font-row={f.id}
          aria-pressed={value === f.id}
          onClick={() => onPick(f.id)}
        >
          <span className="ts-font-name" style={{ fontFamily: titleFont(f.id)!.family }}>
            {f.label}
          </span>
          {value === f.id && <Check className="ts-font-check" aria-hidden />}
        </button>
      ))}
    </div>
  );
}

// -- Colour ---------------------------------------------------------------------------------------

/** Custom colours picked in this tab session (the newest last, three at most). */
let recentColors: string[] = [];
const HEX = /^#[0-9a-f]{6}$/i;

interface EyeDropperCtor {
  new (): { open(): Promise<{ sRGBHex: string }> };
}

function ColorPane({
  cur,
  stored,
  ground,
  set,
  onWrite,
}: PaneProps & {
  stored: TitleStyle | null;
  ground: string;
  onWrite(style: TitleStyle | null): void;
}) {
  const wada = useWada();
  const combos = useMemo(() => (wada ? titleCombos(wada, ground) : []), [wada, ground]);
  const [more, setMore] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [recents, setRecents] = useState(recentColors);
  const gradientOn = Boolean(cur.gradient && cur.gradient.length > 1);
  const swatches = TITLE_SWATCHES.map((sw) => ({ id: sw.id, color: onGround(sw.pair, ground) }));
  const known = new Set([...swatches.map((s) => s.color), ...combos.flatMap((c) => c.colors)]);
  // The custom colours: this session's, and the title's own when it is none of the others.
  const customs = recents.filter((c) => !known.has(c));
  if (!gradientOn && cur.color && !known.has(cur.color) && !customs.includes(cur.color))
    customs.push(cur.color);

  const [hexText, setHexText] = useState(cur.color ?? '');
  useEffect(() => setHexText(cur.color ?? ''), [cur.color]);
  const pickCustom = (hex: string) => {
    const c = hex.toLowerCase();
    if (!HEX.test(c) || c === cur.color) return;
    if (!known.has(c) && !recentColors.includes(c)) {
      recentColors = [...recentColors, c].slice(-3);
      setRecents(recentColors);
    }
    set({ color: c, gradient: null, combo: null });
  };
  // The colour well writes once its picker closes (its `change`), not on every move (`input`).
  const well = useRef<HTMLInputElement>(null);
  const pickRef = useRef(pickCustom);
  pickRef.current = pickCustom;
  useEffect(() => {
    const el = well.current;
    if (!el) return;
    const on = () => pickRef.current(el.value);
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
    // The well remounts when Solid comes back, as well as when it is opened.
  }, [customOpen, gradientOn]);
  const eyeDropper =
    typeof window !== 'undefined'
      ? (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper
      : undefined;

  const toGradient = () => {
    if (gradientOn) return;
    const from = combos.find((c) => c.id === cur.combo) ?? combos[0];
    if (from) set({ gradient: from.colors, color: null, combo: from.id });
  };
  const toSolid = () => {
    if (gradientOn) set({ color: cur.gradient![0], gradient: null });
  };
  const comboLabel = (c: WadaCombo) =>
    t('titleStyle.comboLabel', {
      names: c.colors.map((s) => (wada && colorName(wada, s)) ?? s).join(', '),
      id: c.id,
    });

  const ratio = titleRatio(stored, ground);
  const fails = ratio !== null && ratio < PAIR_CONTRAST;
  const shown = more ? combos : combos.slice(0, COMBO_PAGE);

  return (
    <>
      <Seg
        label={t('titleStyle.fill')}
        values={['solid', 'gradient'] as const}
        value={gradientOn ? 'gradient' : 'solid'}
        text={(v) => t(`titleStyle.fill.${v}`)}
        onPick={(v) => (v === 'gradient' ? toGradient() : toSolid())}
        className="ts-seg-wide"
      />

      {!gradientOn ? (
        <div className="ts-group">
          <span className="ts-label">{t('titleStyle.color')}</span>
          <div className="ts-swatches" role="group" aria-label={t('titleStyle.color')}>
            <button
              type="button"
              className="ts-swatch ts-swatch-auto"
              data-swatch="default"
              aria-pressed={!cur.color}
              aria-label={t('titleStyle.color.default')}
              onClick={() => set({ color: null, gradient: null, combo: null })}
            >
              <span aria-hidden>{t('titleStyle.auto')}</span>
            </button>
            {swatches.map((sw) => (
              <button
                key={sw.id}
                type="button"
                className="ts-swatch"
                data-swatch={sw.id}
                aria-pressed={cur.color === sw.color}
                aria-label={t(`titleStyle.swatch.${sw.id}`)}
                style={{ background: sw.color }}
                onClick={() => set({ color: sw.color, gradient: null, combo: null })}
              />
            ))}
            {customs.map((c) => (
              <button
                key={c}
                type="button"
                className="ts-swatch"
                data-swatch="custom"
                aria-pressed={cur.color === c}
                aria-label={t('titleStyle.customColor', { hex: c })}
                style={{ background: c }}
                onClick={() => set({ color: c, gradient: null, combo: null })}
              />
            ))}
            <button
              type="button"
              className="ts-swatch ts-swatch-add"
              aria-label={t('titleStyle.addColor')}
              aria-expanded={customOpen}
              onClick={() => setCustomOpen((o) => !o)}
              data-title-style-add-color=""
            >
              <Plus aria-hidden />
            </button>
          </div>
          {customOpen && (
            <div className="ts-custom">
              <input
                ref={well}
                type="color"
                className="ts-color-input"
                aria-label={t('titleStyle.pickColor')}
                value={HEX.test(hexText) ? hexText.toLowerCase() : '#c98b6b'}
                onChange={(e) => setHexText(e.target.value)}
              />
              <label className="ts-hex">
                <span className="ts-hint">{t('titleStyle.hex')}</span>
                <input
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={7}
                  value={hexText}
                  placeholder={t('titleStyle.hexPlaceholder')}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setHexText(v);
                    if (HEX.test(v)) pickCustom(v);
                  }}
                  data-title-style-hex=""
                />
              </label>
              {eyeDropper && (
                <Tip label={t('titleStyle.eyedropper')}>
                  <button
                    type="button"
                    className={cn('ts-icon-btn', pressable)}
                    aria-label={t('titleStyle.eyedropper')}
                    onClick={() => {
                      new eyeDropper()
                        .open()
                        .then((r) => pickCustom(r.sRGBHex))
                        .catch(() => undefined);
                    }}
                  >
                    <Pipette aria-hidden />
                  </button>
                </Tip>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="ts-group">
          <span className="ts-label">{t('titleStyle.fill.gradient')}</span>
          <div className="ts-grad-row">
            <div
              className="ts-grad-bar"
              style={{ backgroundImage: gradientCss(cur.gradient!) }}
              aria-hidden
              data-title-style-gradient-bar=""
            >
              {cur.gradient!.map((c, i, a) => (
                <span
                  key={i}
                  className="ts-grad-stop"
                  style={{ left: `${(i / (a.length - 1)) * 100}%`, background: c }}
                />
              ))}
            </div>
            <Tip label={t('titleStyle.reverse')}>
              <button
                type="button"
                className={cn('ts-icon-btn', pressable)}
                aria-label={t('titleStyle.reverse')}
                onClick={() => set({ gradient: [...cur.gradient!].reverse() })}
                data-title-style-reverse=""
              >
                <Repeat2 aria-hidden />
              </button>
            </Tip>
          </div>
        </div>
      )}

      <div className="ts-group">
        <div className="ts-row-head">
          <span className="ts-label">{t('titleStyle.combos')}</span>
          <span className="ts-hint">
            {gradientOn ? t('titleStyle.combosHintBlend') : t('titleStyle.combosHintOne')}
          </span>
        </div>
        <div className="ts-combos" data-mode={gradientOn ? 'gradient' : 'solid'}>
          {shown.map((c) =>
            gradientOn ? (
              <button
                key={c.id}
                type="button"
                className="ts-combo"
                data-combo={c.id}
                aria-pressed={cur.combo === c.id}
                aria-label={comboLabel(c)}
                style={{ backgroundImage: gradientCss(c.colors) }}
                onClick={() => set({ gradient: c.colors, color: null, combo: c.id })}
              />
            ) : (
              <div
                key={c.id}
                className="ts-combo ts-combo-blocks"
                role="group"
                aria-label={comboLabel(c)}
                data-combo={c.id}
              >
                {c.colors.map((col) => (
                  <button
                    key={col}
                    type="button"
                    className="ts-combo-block"
                    aria-pressed={cur.color === col && cur.combo === c.id}
                    aria-label={t('titleStyle.useColor', {
                      name: (wada && colorName(wada, col)) ?? col,
                    })}
                    style={{ background: col }}
                    onClick={() => set({ color: col, gradient: null, combo: c.id })}
                  />
                ))}
              </div>
            ),
          )}
        </div>
        {combos.length > COMBO_PAGE && (
          <button
            type="button"
            className={cn('ts-link-btn', pressable)}
            onClick={() => setMore((m) => !m)}
            data-title-style-more=""
          >
            {more
              ? t('titleStyle.combosFewer')
              : t('titleStyle.combosMore', { count: combos.length - COMBO_PAGE })}
          </button>
        )}
      </div>

      <div className="ts-contrast" data-fails={fails ? '' : undefined} role="status">
        <span className="ts-ratio" data-title-style-ratio="">
          {ratio === null ? t('titleStyle.auto') : `${ratio.toFixed(1)}:1`}
        </span>
        <span className="ts-contrast-text">
          {ratio === null
            ? t('titleStyle.contrastAuto')
            : fails
              ? t('titleStyle.lowContrast')
              : gradientOn
                ? t('titleStyle.contrastOkStops')
                : t('titleStyle.contrastOk')}
        </span>
        {fails && stored && (
          <button
            type="button"
            className={cn('ts-fix', pressable)}
            aria-label={t('titleStyle.fixLabel')}
            onClick={() => onWrite(fixContrast(stored, ground))}
          >
            {t('titleStyle.fix')}
          </button>
        )}
      </div>
    </>
  );
}

// -- Effect ---------------------------------------------------------------------------------------

function EffectPane({
  cur,
  ground,
  drag,
  set,
  dragTo,
  commit,
  settle,
}: PaneProps & {
  ground: string;
  drag: Dragged;
  dragTo(patch: Dragged): void;
  commit(patch: Dragged): void;
  settle(): void;
}) {
  const effect = cur.effect ?? 'none';
  const amount = drag.amount ?? cur.amount ?? TITLE_AMOUNT.initial;
  // Auto has no colour of its own: the tiles show the page's ink, not the panel's.
  const own = titlePaint(cur, ground);
  const paint =
    own.color || own.gradient
      ? own
      : { color: onGround(TITLE_SWATCHES[0].pair, ground), gradient: null };
  const tileInk = onGround(TILE_INK, ground);
  const amountLabel =
    effect === 'none' ? '' : t(`titleStyle.amount.${effect as Exclude<TitleEffect, 'none'>}`);
  return (
    <>
      <div className="ts-group">
        <span className="ts-label">{t('titleStyle.effect')}</span>
        <div className="ts-tiles" role="group" aria-label={t('titleStyle.effect')}>
          {TITLE_EFFECTS.map((e) => {
            const css = titleCss(
              { ...cur, effect: e, case: 'none', tracking: 0, amount },
              paint,
              'page',
            );
            return (
              <button
                key={e}
                type="button"
                className={cn('ts-tile', pressable)}
                aria-pressed={effect === e}
                data-effect-tile={e}
                style={{ background: ground }}
                onClick={() => set({ effect: e })}
              >
                <span
                  className="ts-tile-sample ts-styled"
                  aria-hidden
                  data-title-styled=""
                  data-paint={css['data-paint']}
                  data-effect={css['data-effect']}
                  style={css.style}
                >
                  {t('titleStyle.sample')}
                </span>
                <span className="ts-tile-name" style={{ color: tileInk }}>
                  {t(`titleStyle.effect.${e}`)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {effect !== 'none' && (
        <label className="ts-group ts-amount">
          <span className="ts-row-head">
            <span className="ts-label">{amountLabel}</span>
            <span className="ts-value">{amount}</span>
          </span>
          <Slider
            min={TITLE_AMOUNT.min}
            max={TITLE_AMOUNT.max}
            step={TITLE_AMOUNT.step}
            value={[amount]}
            onValueChange={([v]) => dragTo({ amount: v })}
            onValueCommit={([v]) => commit({ amount: v })}
            onPointerUp={settle}
            thumbLabel={amountLabel}
            valueText={String(amount)}
          />
        </label>
      )}
      <p className="ts-hint">{t('titleStyle.effectNote')}</p>
    </>
  );
}

// -- Motion ---------------------------------------------------------------------------------------

function MotionPane({
  cur,
  ground,
  set,
  onReplay,
}: PaneProps & { ground: string; onReplay?(): void }) {
  const intro = cur.intro ?? 'none';
  const ink = editColor(titlePaint(cur, ground)) ?? onGround(TITLE_SWATCHES[0].pair, ground);
  const tileInk = onGround(TILE_INK, ground);
  const face: CSSProperties = {
    fontFamily: titleFont(cur.font)?.family,
    fontWeight: cur.weight,
    fontStyle: cur.italic ? 'italic' : 'normal',
    color: ink,
  };
  return (
    <>
      <div className="ts-row-head">
        <span className="ts-label">{t('titleStyle.intro')}</span>
        {onReplay && (
          <button
            type="button"
            className={cn('ts-replay', pressable)}
            disabled={intro === 'none'}
            onClick={onReplay}
            data-title-style-replay=""
          >
            <RotateCcw aria-hidden />
            {t('titleStyle.replay')}
          </button>
        )}
      </div>
      <div className="ts-tiles" role="group" aria-label={t('titleStyle.intro')}>
        {TITLE_INTROS.map((i) => (
          <button
            key={i}
            type="button"
            className={cn('ts-tile ts-intro-tile', pressable)}
            aria-pressed={intro === i}
            data-intro-tile={i}
            style={{ background: ground }}
            onClick={() => set({ intro: i })}
          >
            <span className="ts-pv-stage" aria-hidden>
              <span className="ts-pv" data-pv={i} style={face}>
                {t('titleStyle.sample')}
              </span>
              {i === 'underline' && <span className="ts-pv-line" style={{ background: ink }} />}
            </span>
            <span className="ts-tile-name" style={{ color: tileInk }}>
              {t(`titleStyle.intro.${i}`)}
            </span>
          </button>
        ))}
      </div>
      <p className="ts-hint">{t('titleStyle.introNote')}</p>
    </>
  );
}

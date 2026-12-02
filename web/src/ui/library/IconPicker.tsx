// The icon picker (2026-11-21, mockup D; the user: "Icon picker is good. Incorporate
// ~/Desktop/color to easily select nice color combo;s"): a popover titled
// "Icon for <name>", opened from a sidebar row's tile or its menu's "Icon and color…". Tabs for a
// Lucide glyph (suggested from the name first, then the whole set, loaded lazily), an emoji, up to
// three letters, or an uploaded SVG or picture; then the colours: ten swatches and Sanzo Wada's
// pairs (wada.ts iconPairs). Every pick is written at once (block_props `icon`, through
// writeCollectionProps); Remove goes back to the icon the name suggests.
import { Shuffle, Upload } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  defaultIcon,
  ICON_KEYWORDS,
  monogram,
  readIcon,
  resolveIcon,
  suggestedGlyphs,
  type CollectionIcon,
} from '@/core/page/identity_props';
import { colorName, iconPairs, useWada, type IconPair } from '@/data/wada';
import { hasMessage, t } from '@/messages/t';
import { resolvedTheme } from '@/prefs/theme';
import { useApp } from '@/ui/app/context';
import { useShellLook } from '@/ui/home/useShellLook';
import { Popover, PopoverAnchor, PopoverContent } from '@/ui/kit/popover';
import { IconTile } from '@/ui/look/CollectionIcon';
import { glyphNames, STATIC_GLYPHS, useGlyph } from '@/ui/look/glyphs';
import { useWriteCollectionProps } from '@/ui/look/useWriteCollectionProps';
import { EMOJI } from './emoji';
import { fileIcon, IconUploadError, svgIcon } from './icon_upload';
import '@/styles/sidebar_icons.css';

export type PickerTab = 'icons' | 'emoji' | 'letters' | 'upload';
const TABS: readonly PickerTab[] = ['icons', 'emoji', 'letters', 'upload'];

/**
 * Ten icon colours that read at 3:1 on the light and the dark surface. On a tile with no fill the
 * glyph is drawn nudged until it reads on its own tint (CollectionIcon tileInk).
 */
export const ICON_SWATCHES: readonly (readonly [id: string, hex: string])[] = [
  ['gold', '#b8860b'],
  ['amber', '#c27c0e'],
  ['clay', '#b5653a'],
  ['ember', '#d0502a'],
  ['rose', '#c8467a'],
  ['violet', '#7a5cf0'],
  ['blue', '#2f7de1'],
  ['teal', '#13917e'],
  ['sage', '#5f8f3e'],
  ['stone', '#857565'],
];

/** Glyphs shown at a time, and how many more "More icons" adds. */
export const GLYPH_PAGE = 96;
/** Wada pairs shown before "More", and how many more each press adds. */
export const COMBO_FIRST = 10;
export const COMBO_PAGE = 30;
const GRID_COLS = 8;
/** Below this width (px) the picker opens under its tile. */
const NARROW = 640;

const tabOf = (icon: CollectionIcon | null): PickerTab =>
  icon?.kind === 'emoji'
    ? 'emoji'
    : icon?.kind === 'letters'
      ? 'letters'
      : icon?.kind === 'image'
        ? 'upload'
        : 'icons';

/**
 * A glyph's accessible name: its own label for the curated (static and keyword) glyphs, else its
 * Lucide name in words, through the catalog either way.
 */
export function glyphLabel(glyph: string): string {
  const own = `iconPicker.glyph.${glyph}`;
  return hasMessage(own) ? t(own) : t('iconPicker.glyph', { name: glyph.replaceAll('-', ' ') });
}

/** The icon with only its shape (no colours). */
function shapeOf(icon: CollectionIcon): CollectionIcon {
  const shape = { ...icon };
  delete shape.fg;
  delete shape.bg;
  return shape;
}

/** The colours of an icon, as they are stored (absent keys stay absent). */
function colorsOf(icon: CollectionIcon | null): Pick<CollectionIcon, 'fg' | 'bg'> {
  const out: Pick<CollectionIcon, 'fg' | 'bg'> = {};
  if (icon?.fg) out.fg = icon.fg;
  if (icon && icon.bg !== undefined) out.bg = icon.bg;
  return out;
}

/** Glyph names matching a search: by name, then by the keywords that suggest them. */
export function searchGlyphs(names: readonly string[], query: string): string[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '-');
  if (!q) return [...names];
  const known = new Set(names);
  const out = names.filter((n) => n.includes(q));
  for (const [word, glyph] of Object.entries(ICON_KEYWORDS)) {
    if (word.startsWith(q) && known.has(glyph) && !out.includes(glyph)) out.push(glyph);
  }
  return out;
}

/** Every glyph name: the static ones at once, then the whole Lucide set once it has loaded. */
function useAllGlyphs(): { names: string[]; loading: boolean } {
  const statics = useMemo(() => Object.keys(STATIC_GLYPHS), []);
  const [all, setAll] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    void glyphNames()
      .then((names) => {
        if (!live) return;
        const seen = new Set(statics);
        setAll([...statics, ...names.filter((n) => !seen.has(n)).sort()]);
      })
      .catch(() => live && setAll(statics));
    return () => {
      live = false;
    };
  }, [statics]);
  return { names: all ?? statics, loading: all === null };
}

/** Arrow keys move the focus within a grid of buttons (`cols` a row). */
function gridKeys(cols: number) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const step =
      e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowLeft'
          ? -1
          : e.key === 'ArrowDown'
            ? cols
            : e.key === 'ArrowUp'
              ? -cols
              : 0;
    if (!step) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const next = buttons[Math.min(buttons.length - 1, Math.max(0, at + step))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
}

function GlyphCell({
  name,
  selected,
  color,
  onPick,
}: {
  name: string;
  selected: boolean;
  color: string;
  onPick(name: string): void;
}) {
  const Glyph = useGlyph(name);
  return (
    <button
      type="button"
      className="ip-cell pressable"
      aria-label={glyphLabel(name)}
      aria-pressed={selected}
      data-glyph={name}
      style={selected ? { color } : undefined}
      onClick={() => onPick(name)}
    >
      {Glyph ? <Glyph aria-hidden /> : <span className="ip-cell-wait" aria-hidden />}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ip-section">
      <div className="ip-label">{title}</div>
      {children}
    </div>
  );
}

function IconsTab({
  name,
  current,
  color,
  onPick,
}: {
  name: string;
  current: string | null;
  color: string;
  onPick(glyph: string): void;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(GLYPH_PAGE);
  const { names, loading } = useAllGlyphs();
  const suggested = useMemo(() => suggestedGlyphs(name), [name]);
  const found = useMemo(() => searchGlyphs(names, query), [names, query]);
  const shown = found.slice(0, limit);
  const keys = gridKeys(GRID_COLS);
  return (
    <>
      <label className="ip-search">
        <span className="sr-only">{t('iconPicker.search')}</span>
        <input
          type="search"
          value={query}
          placeholder={t('iconPicker.searchPlaceholder')}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(GLYPH_PAGE);
          }}
          data-icon-search
        />
      </label>
      {!query && suggested.length > 0 && (
        <Section title={t('iconPicker.suggested', { name })}>
          <div className="ip-grid" onKeyDown={keys} data-suggested>
            {suggested.map((g) => (
              <GlyphCell key={g} name={g} selected={current === g} color={color} onPick={onPick} />
            ))}
          </div>
        </Section>
      )}
      <Section title={t('iconPicker.all')}>
        <div className="ip-scroll">
          {shown.length > 0 ? (
            <div className="ip-grid" onKeyDown={keys} data-all-glyphs>
              {shown.map((g) => (
                <GlyphCell
                  key={g}
                  name={g}
                  selected={current === g}
                  color={color}
                  onPick={onPick}
                />
              ))}
            </div>
          ) : (
            <p className="ip-empty">
              {loading ? t('iconPicker.loading') : t('iconPicker.noIcons', { query })}
            </p>
          )}
          {found.length > limit && (
            <button
              type="button"
              className="ip-btn ip-more pressable"
              onClick={() => setLimit((n) => n + GLYPH_PAGE)}
            >
              {t('iconPicker.moreIcons')}
            </button>
          )}
        </div>
      </Section>
    </>
  );
}

function EmojiTab({ current, onPick }: { current: string | null; onPick(emoji: string): void }) {
  const [query, setQuery] = useState('');
  const [own, setOwn] = useState('');
  const q = query.trim().toLowerCase();
  const list = useMemo(
    () =>
      EMOJI.map(([e, slug]) => ({ e, label: t(`iconPicker.emoji.${slug}`) })).filter(
        ({ label }) => !q || label.toLowerCase().includes(q),
      ),
    [q],
  );
  const ownValid = !!readIcon({ kind: 'emoji', value: own });
  return (
    <>
      <label className="ip-search">
        <span className="sr-only">{t('iconPicker.emojiSearch')}</span>
        <input
          type="search"
          value={query}
          placeholder={t('iconPicker.emojiSearchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="ip-scroll">
        {list.length > 0 ? (
          <div className="ip-grid" data-emoji-grid onKeyDown={gridKeys(GRID_COLS)}>
            {list.map(({ e, label }) => (
              <button
                key={e}
                type="button"
                className="ip-cell ip-emoji pressable"
                aria-label={label}
                aria-pressed={current === e}
                onClick={() => onPick(e)}
              >
                <span aria-hidden>{e}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="ip-empty">{t('iconPicker.noEmoji', { query })}</p>
        )}
      </div>
      <form
        className="ip-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (ownValid) onPick(own.trim());
        }}
      >
        <label className="ip-search flex-1">
          <span className="sr-only">{t('iconPicker.emojiOwn')}</span>
          <input
            value={own}
            maxLength={16}
            placeholder={t('iconPicker.emojiOwn')}
            onChange={(e) => setOwn(e.target.value)}
          />
        </label>
        <button type="submit" className="ip-btn pressable" disabled={!ownValid}>
          {t('iconPicker.emojiUse')}
        </button>
      </form>
    </>
  );
}

function LettersTab({
  name,
  current,
  colors,
  onPick,
}: {
  name: string;
  current: string | null;
  colors: { fg: string; bg: string | null };
  onPick(letters: string): void;
}) {
  const [value, setValue] = useState(current ?? monogram(name));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = pending.current;
    pending.current = null;
    if (v !== null) onPick(v);
  }, [onPick]);
  useEffect(() => flush, [flush]);
  const valid = (v: string) => !!readIcon({ kind: 'letters', value: v });
  const preview: CollectionIcon = {
    kind: 'letters',
    value: valid(value) ? value.trim() : monogram(name),
  };
  const id = useId();
  return (
    <div className="ip-letters">
      <IconTile icon={preview} colors={colors} size={64} />
      <div className="ip-section flex-1">
        <label htmlFor={id} className="ip-label">
          {t('iconPicker.letters')}
        </label>
        <input
          id={id}
          className="ip-input"
          value={value}
          maxLength={8}
          autoComplete="off"
          spellCheck={false}
          data-letters-input
          onChange={(e) => {
            const v = e.target.value;
            setValue(v);
            if (!valid(v) || v.trim() === current) return;
            pending.current = v.trim();
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(flush, 300);
          }}
          onBlur={flush}
          onKeyDown={(e) => e.key === 'Enter' && flush()}
        />
      </div>
    </div>
  );
}

function UploadTab({
  current,
  colors,
  onPick,
}: {
  current: CollectionIcon | null;
  colors: { fg: string; bg: string | null };
  onPick(src: string, mono: boolean): void;
}) {
  const [state, setState] = useState<'idle' | 'reading' | 'too_big' | 'unreadable'>('idle');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const take = async (job: () => Promise<{ src: string; mono: boolean }>) => {
    setState('reading');
    try {
      const { src, mono } = await job();
      setState('idle');
      onPick(src, mono);
    } catch (e) {
      setState(e instanceof IconUploadError ? e.code : 'unreadable');
    }
  };
  const fromFiles = (files: FileList | null | undefined) => {
    const file = files?.[0];
    if (file) void take(() => fileIcon(file));
  };
  // A paste anywhere in the picker while this tab is open: the focus is then on the tab, a button
  // or the zone itself (a click focuses it), never on the zone alone, so it is heard on the whole
  // popover rather than on the zone. Text fields keep their own paste.
  const paste = useRef<(e: ClipboardEvent) => void>(() => undefined);
  paste.current = (e: ClipboardEvent) => {
    const at = e.target instanceof Element ? e.target : null;
    if (e.defaultPrevented || at?.closest('textarea, [contenteditable], input:not([type="file"])'))
      return;
    const data = e.clipboardData;
    if (!data) return;
    if (data.files.length) {
      e.preventDefault();
      fromFiles(data.files);
      return;
    }
    const text = data.getData('text/plain');
    if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) {
      e.preventDefault();
      void take(async () => svgIcon(text));
    }
  };
  useEffect(() => {
    const root =
      zone.current?.closest('[role="dialog"]') ?? zone.current?.closest('[data-icon-picker]');
    if (!root) return;
    const listener = (e: Event) => paste.current(e as ClipboardEvent);
    root.addEventListener('paste', listener);
    return () => root.removeEventListener('paste', listener);
  }, []);
  return (
    <div
      ref={zone}
      className="ip-drop"
      tabIndex={-1}
      data-over={over || undefined}
      data-icon-drop
      onDragOver={(e: DragEvent) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        fromFiles(e.dataTransfer.files);
      }}
    >
      {current?.kind === 'image' ? (
        <IconTile
          icon={current}
          colors={colors}
          size={48}
          aria-hidden={false}
          role="img"
          aria-label={t('iconPicker.uploadCurrent')}
        />
      ) : (
        <Upload className="ip-drop-mark" aria-hidden />
      )}
      <span className="ip-drop-title">{t('iconPicker.uploadDrop')}</span>
      <span className="ip-hint">{t('iconPicker.uploadHint')}</span>
      <input
        ref={input}
        type="file"
        accept="image/svg+xml,.svg,image/png,image/jpeg,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-icon-file
        onChange={(e) => {
          fromFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <button type="button" className="ip-btn pressable" onClick={() => input.current?.click()}>
        {t('iconPicker.uploadChoose')}
      </button>
      <p
        className="ip-status"
        role={state === 'too_big' || state === 'unreadable' ? 'alert' : 'status'}
        data-upload-state={state}
      >
        {state === 'reading'
          ? t('iconPicker.uploadReading')
          : state === 'too_big'
            ? t('iconPicker.uploadTooBig')
            : state === 'unreadable'
              ? t('iconPicker.uploadUnreadable')
              : null}
      </p>
    </div>
  );
}

function Combos({
  pairs,
  names,
  current,
  onPick,
}: {
  pairs: IconPair[];
  names: (hex: string) => string;
  current: CollectionIcon | null;
  onPick(pair: IconPair): void;
}) {
  const [shown, setShown] = useState(COMBO_FIRST);
  const more = shown < pairs.length;
  return (
    <div className="ip-section">
      <div className="ip-label">
        {t('iconPicker.combos')}
        <span className="ip-label-note">{t('iconPicker.combosHint')}</span>
      </div>
      <div
        className="ip-combos"
        data-combos
        data-open={shown > COMBO_FIRST || undefined}
        onKeyDown={gridKeys(COMBO_FIRST)}
      >
        {pairs.slice(0, shown).map((p) => (
          <button
            key={`${p.bg}|${p.fg}`}
            type="button"
            className="ip-combo pressable"
            aria-label={t('iconPicker.combo', { bg: names(p.bg), fg: names(p.fg) })}
            aria-pressed={current?.bg === p.bg && current?.fg === p.fg}
            data-bg={p.bg}
            data-fg={p.fg}
            onClick={() => onPick(p)}
          >
            <span style={{ background: p.bg }} />
            <span style={{ background: p.fg }} />
          </button>
        ))}
      </div>
      {pairs.length > COMBO_FIRST && (
        <div className="ip-row">
          {more && (
            <button
              type="button"
              className="ip-btn ip-btn-quiet pressable"
              aria-expanded={shown > COMBO_FIRST}
              data-combos-more
              onClick={() => setShown((n) => n + COMBO_PAGE)}
            >
              {t('iconPicker.more')}
            </button>
          )}
          {shown > COMBO_FIRST && (
            <button
              type="button"
              className="ip-btn ip-btn-quiet pressable"
              onClick={() => setShown(COMBO_FIRST)}
            >
              {t('iconPicker.fewer')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The picker's body (inside the popover; on its own in tests). */
export function IconPickerPanel({
  collectionId,
  name,
  titleId,
}: {
  collectionId: string;
  name: string;
  titleId?: string;
}) {
  const { prefs } = useApp();
  const shell = useShellLook(collectionId, name);
  const write = useWriteCollectionProps();
  const stored = useMemo(() => (shell.icon ? (readIcon(shell.icon) ?? null) : null), [shell.icon]);
  // What the person picked here, shown at once; the stored icon catches up through sync.
  const [own, setOwn] = useState<CollectionIcon | null>(stored);
  const [tab, setTab] = useState<PickerTab>(() => tabOf(stored));
  const tabsId = useId();
  const resolved = resolveIcon(own, name, shell.accent);
  const colors = { fg: resolved.fg, bg: resolved.bg };
  const dark =
    resolvedTheme(prefs, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false) ===
    'dark';
  const wada = useWada();
  const pairs = useMemo(() => (wada ? iconPairs(wada, dark ? 'dark' : 'light') : []), [wada, dark]);
  const names = useCallback((hex: string) => (wada && colorName(wada, hex)) || hex, [wada]);

  const apply = (next: CollectionIcon | null) => {
    setOwn(next);
    void write(collectionId, { icon: next });
  };
  const base = own ?? defaultIcon(name);
  const shape = (s: CollectionIcon) => apply({ ...s, ...colorsOf(own) } as CollectionIcon);
  const setColors = (fg: string | null, bg: string | null | undefined) => {
    // Auto on the name's default keeps it the default (it follows a rename; Remove stays off).
    if (!own && !fg && bg === undefined) return;
    const next = shapeOf(base);
    if (fg) next.fg = fg;
    if (bg !== undefined) next.bg = bg;
    apply(next);
  };
  const shuffle = () => {
    const glyphs = suggestedGlyphs(name);
    const pool = glyphs.length ? glyphs : Object.keys(STATIC_GLYPHS);
    const glyph = pool[Math.floor(Math.random() * pool.length)];
    const next: CollectionIcon = { kind: 'glyph', name: glyph };
    if (pairs.length) {
      const p = pairs[Math.floor(Math.random() * pairs.length)];
      next.fg = p.fg;
      next.bg = p.bg;
    } else {
      next.fg = ICON_SWATCHES[Math.floor(Math.random() * ICON_SWATCHES.length)][1];
    }
    apply(next);
  };
  const tabKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.indexOf(tab);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = TABS[(at + step + TABS.length) % TABS.length];
    setTab(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  const glyph = own?.kind === 'glyph' ? own.name : null;
  const swatch = own && !own.bg ? (own.fg ?? null) : null;

  return (
    <div className="ip" data-icon-picker>
      <div className="ip-head">
        <IconTile
          icon={resolved.icon}
          colors={colors}
          size={40}
          name={name}
          data-icon-preview
          data-kind-own={own ? own.kind : undefined}
        />
        <h2 id={titleId} className="ip-title">
          {t('iconPicker.title', { name })}
        </h2>
      </div>
      <div
        role="tablist"
        aria-label={t('iconPicker.kinds')}
        className="ip-tabs"
        onKeyDown={tabKeys}
      >
        {TABS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`${tabsId}-${k}`}
            aria-selected={tab === k}
            aria-controls={`${tabsId}-panel`}
            tabIndex={tab === k ? 0 : -1}
            data-tab={k}
            className="ip-tab"
            onClick={() => setTab(k)}
          >
            {t(`iconPicker.tab.${k}`)}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${tabsId}-panel`}
        aria-labelledby={`${tabsId}-${tab}`}
        className="ip-panel"
      >
        {tab === 'icons' && (
          <IconsTab
            name={name}
            current={glyph}
            color={colors.fg}
            onPick={(g) => shape({ kind: 'glyph', name: g })}
          />
        )}
        {tab === 'emoji' && (
          <EmojiTab
            current={own?.kind === 'emoji' ? own.value : null}
            onPick={(value) => shape({ kind: 'emoji', value })}
          />
        )}
        {tab === 'letters' && (
          <LettersTab
            name={name}
            current={own?.kind === 'letters' ? own.value : null}
            colors={colors}
            onPick={(value) => shape({ kind: 'letters', value })}
          />
        )}
        {tab === 'upload' && (
          <UploadTab
            current={own?.kind === 'image' ? own : null}
            colors={colors}
            onPick={(src, mono) =>
              shape(mono ? { kind: 'image', src, mono: true } : { kind: 'image', src })
            }
          />
        )}
      </div>
      <div className="ip-section">
        <div className="ip-label">{t('iconPicker.colors')}</div>
        <div
          role="radiogroup"
          aria-label={t('iconPicker.colors')}
          className="ip-swatches"
          onKeyDown={gridKeys(ICON_SWATCHES.length + 1)}
        >
          <button
            type="button"
            role="radio"
            aria-checked={!own?.fg && !own?.bg}
            aria-label={t('iconPicker.color.auto')}
            className="ip-swatch ip-swatch-auto pressable"
            style={{ '--sw': shell.accent } as CSSProperties}
            onClick={() => setColors(null, undefined)}
          />
          {ICON_SWATCHES.map(([id, hex]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={swatch === hex}
              aria-label={t(`iconPicker.color.${id}`)}
              className="ip-swatch pressable"
              data-swatch={hex}
              style={{ '--sw': hex } as CSSProperties}
              onClick={() => setColors(hex, undefined)}
            />
          ))}
        </div>
      </div>
      {pairs.length > 0 && (
        <Combos pairs={pairs} names={names} current={own} onPick={(p) => setColors(p.fg, p.bg)} />
      )}
      <div className="ip-foot">
        <button type="button" className="ip-btn pressable" onClick={shuffle} data-shuffle>
          <Shuffle aria-hidden />
          {t('iconPicker.shuffle')}
        </button>
        <button
          type="button"
          className="ip-btn ip-btn-quiet pressable"
          disabled={!own}
          onClick={() => apply(null)}
          data-remove-icon
        >
          {t('iconPicker.remove')}
        </button>
        <span className="ip-saved">{t('iconPicker.saved')}</span>
      </div>
    </div>
  );
}

/**
 * The picker as a popover at `anchor` (a row's tile). The popover is outside the row in React's
 * tree, so its keys, clicks and drops never reach the row's handlers.
 */
export function IconPicker({
  collectionId,
  name,
  open,
  onOpenChange,
  anchor,
  returnFocus,
}: {
  collectionId: string;
  name: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  anchor: RefObject<HTMLElement | null>;
  /** Where the focus goes when it closes (the row's link); else where Radix puts it. */
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const titleId = useId();
  // Beside the sidebar on a wide screen; under the tile on a phone, where there is no room beside.
  const side = typeof window !== 'undefined' && window.innerWidth < NARROW ? 'bottom' : 'right';
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        side={side}
        align="start"
        collisionPadding={12}
        aria-labelledby={titleId}
        className="ip-pop p-3"
        onCloseAutoFocus={(e) => {
          const el = returnFocus?.current;
          if (!el) return;
          e.preventDefault();
          el.focus();
        }}
      >
        <IconPickerPanel collectionId={collectionId} name={name} titleId={titleId} />
      </PopoverContent>
    </Popover>
  );
}

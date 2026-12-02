// The floating format toolbar of a page's text (WP-10.15, ADR-0013 §3 "a floating toolbar
// formats a selection"; Craft's and Notion's). Selecting text raises it over the selection: turn
// the block into another style, bold, italic, strike, code, a link, a highlight and a text color.
// Its panels open in place, the bar morphing to fit them (no second popover to chase): the link
// field, the colors, the styles. With the caret in a link and nothing selected it shows the link,
// to open, change or remove. The editor keeps the focus, except while the link field is typed in.
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import {
  Bold,
  ChevronDown,
  ChevronLeft,
  Code,
  CornerDownLeft,
  ExternalLink,
  Highlighter,
  Italic,
  Link,
  Strikethrough,
  Unlink,
  Baseline,
  type LucideIcon,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { DUR_FAST, EASE_OUT } from '@/ui/kit/motion';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import { TEXT_STYLES, textIcon, type TextStyle } from '../inspector/inserts';
import { pageTheme, type PageTheme } from '../look';
import { SAFE_HREF, toneColor } from './extensions';
import { TextSwatches, WashSwatches } from './Swatches';

type Mode = 'main' | 'link' | 'color' | 'turn';

/** A typed link as an address: "example.com" gets https://, a bare address mailto:. */
export function normalizeHref(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (SAFE_HREF.test(v)) {
    try {
      return new URL(v).href === v || v.startsWith('mailto:') ? v : new URL(v).href;
    } catch {
      return null;
    }
  }
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  if (/^[^\s/:]+\.[^\s/]{2,}(\/\S*)?$/.test(v)) return `https://${v}`;
  return null;
}

export interface FormatToolbarProps {
  editor: Editor;
  blockId: string;
  style: TextStyle;
  /** Changes when ⌘K asks for the link field. */
  linkAsk: number;
  /** A shortcut's keys on a Mac and elsewhere. */
  keys(mac: string, other: string): string;
  /** True while the slash menu is open. */
  hidden: boolean;
  onStyle(style: TextStyle): void;
  /** The styles "Turn into" offers (a note's notebook offers only what Markdown holds). */
  styles?: readonly TextStyle[];
  /** Highlights and text colors (a note has none: they have no Markdown, R-30). */
  colors?: boolean;
}

interface Snapshot {
  focused: boolean;
  empty: boolean;
  from: number;
  to: number;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: string | null;
  highlight: boolean;
  wash: string | null;
  color: string | null;
}

function snapshot(editor: Editor): Snapshot {
  const { selection } = editor.state;
  const link = editor.getAttributes('link').href;
  const wash = editor.getAttributes('highlight').color;
  const color = editor.getAttributes('textStyle').color;
  return {
    focused: editor.isFocused,
    empty: selection.empty,
    from: selection.from,
    to: selection.to,
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    strike: editor.isActive('strike'),
    code: editor.isActive('code'),
    link: editor.isActive('link') && typeof link === 'string' ? link : null,
    highlight: editor.isActive('highlight'),
    wash: typeof wash === 'string' ? wash : null,
    color: typeof color === 'string' ? color : null,
  };
}

export function FormatToolbar({
  editor,
  style,
  linkAsk,
  keys,
  hidden,
  onStyle,
  styles = TEXT_STYLES,
  colors = true,
}: FormatToolbarProps) {
  const reduce = useReducedMotion();
  const s = useEditorState({ editor, selector: ({ editor: e }) => snapshot(e) });
  const [mode, setMode] = useState<Mode>('main');
  const [href, setHref] = useState('');
  const [bad, setBad] = useState(false);
  const [box, setBox] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const within = useRef(false);

  // ⌘K: the link field, filled with the link there.
  useEffect(() => {
    if (!linkAsk) return;
    setHref(editor.getAttributes('link').href ?? '');
    setBad(false);
    setMode('link');
  }, [linkAsk, editor]);

  const selecting = s.focused && !s.empty;
  const inLink = s.focused && s.empty && s.link !== null;
  const open = !hidden && (selecting || inLink || mode !== 'main');

  // Back to the bar when the selection goes.
  useEffect(() => {
    if (!s.focused && mode !== 'link' && !within.current) setMode('main');
    if (s.focused && s.empty && mode !== 'main' && mode !== 'link') setMode('main');
  }, [s.focused, s.empty, mode]);

  // Over the selection's first line, centered on it; under it at the window's top.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      try {
        const a = editor.view.coordsAtPos(s.from);
        const b = editor.view.coordsAtPos(s.to);
        const sameLine = Math.abs(a.top - b.top) < 4;
        const left = sameLine ? (a.left + b.right) / 2 : a.left + 120;
        const below = a.top < 72;
        setBox({ left, top: below ? b.bottom + 10 : a.top - 10, below });
      } catch {
        setBox({ left: 0, top: 0, below: false });
      }
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    // The page moves under it too (the inspector opening, blocks above growing).
    const moved = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    moved?.observe(editor.view.dom);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      moved?.disconnect();
    };
  }, [open, s.from, s.to, editor, mode]);

  // Keeps the bar inside the window.
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el || !box) return;
    // offsetWidth: the bar's own width, not scaled by its entrance.
    const half = el.offsetWidth / 2;
    const min = 12 + half;
    const max = window.innerWidth - 12 - half;
    setShift(box.left < min ? min - box.left : box.left > max ? max - box.left : 0);
  }, [box, mode, s.link]);

  useEffect(() => {
    if (mode === 'link') requestAnimationFrame(() => field.current?.focus());
  }, [mode]);

  const chain = () => editor.chain().focus();
  const back = () => {
    setMode('main');
    editor.commands.focus();
  };

  const applyLink = () => {
    const next = normalizeHref(href);
    if (href.trim() && !next) {
      setBad(true);
      return;
    }
    if (next) chain().extendMarkRange('link').setLink({ href: next }).run();
    else chain().extendMarkRange('link').unsetLink().run();
    setMode('main');
  };

  const mark = (
    icon: LucideIcon,
    label: string,
    active: boolean,
    run: () => void,
    shortcut?: string,
  ) => (
    <ToolButton
      icon={icon}
      label={shortcut ? t('page.format.withKeys', { name: label, keys: shortcut }) : label}
      active={active}
      onClick={run}
    />
  );

  let body: ReactNode;
  if (mode === 'link') {
    body = (
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          applyLink();
        }}
      >
        <ToolButton icon={ChevronLeft} label={t('page.format.back')} onClick={back} />
        <input
          ref={field}
          value={href}
          onChange={(e) => {
            setHref(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              back();
            }
          }}
          onBlur={(e) => {
            if (!bar.current?.contains(e.relatedTarget as Node | null)) setMode('main');
          }}
          placeholder={t('page.format.linkPlaceholder')}
          aria-label={t('page.format.link')}
          aria-invalid={bad || undefined}
          className="page-toolbar-field"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
        />
        <ToolButton icon={CornerDownLeft} label={t('page.format.linkApply')} submit />
        {s.link && (
          <ToolButton
            icon={Unlink}
            label={t('page.format.linkRemove')}
            onClick={() => {
              chain().extendMarkRange('link').unsetLink().run();
              setMode('main');
            }}
          />
        )}
        {bad && (
          <span className="sr-only" role="alert">
            {t('page.format.linkBad')}
          </span>
        )}
      </form>
    );
  } else if (mode === 'color') {
    body = (
      <div className="flex items-start gap-1">
        <ToolButton icon={ChevronLeft} label={t('page.format.back')} onClick={back} />
        <div className="grid gap-2 py-1 pr-1">
          <p className="page-toolbar-label">{t('page.format.colorTitle')}</p>
          <TextSwatches
            value={s.color}
            onPick={(hex) => (hex ? chain().setColor(hex).run() : chain().unsetColor().run())}
          />
          <p className="page-toolbar-label">{t('page.format.highlightTitle')}</p>
          <WashSwatches
            value={s.wash}
            active={s.highlight}
            onPick={(hex) =>
              hex ? chain().setHighlight({ color: hex }).run() : chain().unsetHighlight().run()
            }
          />
        </div>
      </div>
    );
  } else if (mode === 'turn') {
    body = (
      <div className="flex items-start gap-1">
        <ToolButton icon={ChevronLeft} label={t('page.format.back')} onClick={back} />
        <div
          className="grid grid-cols-2 gap-0.5 py-0.5 pr-0.5"
          role="menu"
          aria-label={t('page.format.turnInto')}
        >
          {styles.map((st) => {
            const Icon = textIcon(st);
            return (
              <button
                key={st}
                type="button"
                role="menuitemradio"
                aria-checked={st === style}
                className="page-toolbar-style"
                onClick={() => {
                  onStyle(st);
                  back();
                }}
              >
                <Icon className="size-4 text-muted" aria-hidden />
                {t(`page.text.${st}`)}
              </button>
            );
          })}
        </div>
      </div>
    );
  } else if (inLink && !selecting && s.link) {
    body = (
      <div className="flex items-center gap-1">
        <a
          href={s.link}
          target="_blank"
          rel="noopener noreferrer"
          className="page-toolbar-url"
          onMouseDown={(e) => e.preventDefault()}
        >
          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{s.link.replace(/^(https?:\/\/|mailto:)/, '')}</span>
        </a>
        <span className="page-toolbar-rule" aria-hidden />
        <ToolButton
          icon={Link}
          label={t('page.format.link')}
          onClick={() => {
            editor.chain().extendMarkRange('link').run();
            setHref(s.link ?? '');
            setMode('link');
          }}
        />
        <ToolButton
          icon={Unlink}
          label={t('page.format.linkRemove')}
          onClick={() => chain().extendMarkRange('link').unsetLink().run()}
        />
      </div>
    );
  } else {
    const StyleIcon = textIcon(style);
    body = (
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          className="page-toolbar-turn"
          aria-label={t('page.format.turnInto')}
          aria-haspopup="menu"
          onClick={() => setMode('turn')}
        >
          <StyleIcon className="size-4" aria-hidden />
          <span>{t(`page.text.${style}`)}</span>
          <ChevronDown className="size-3.5 text-muted" aria-hidden />
        </button>
        <span className="page-toolbar-rule" aria-hidden />
        {mark(
          Bold,
          t('page.format.bold'),
          s.bold,
          () => chain().toggleBold().run(),
          keys('⌘B', 'Ctrl+B'),
        )}
        {mark(
          Italic,
          t('page.format.italic'),
          s.italic,
          () => chain().toggleItalic().run(),
          keys('⌘I', 'Ctrl+I'),
        )}
        {mark(
          Strikethrough,
          t('page.format.strike'),
          s.strike,
          () => chain().toggleStrike().run(),
          keys('⇧⌘S', 'Ctrl+Shift+S'),
        )}
        {mark(
          Code,
          t('page.format.code'),
          s.code,
          () => chain().toggleCode().run(),
          keys('⌘E', 'Ctrl+E'),
        )}
        {mark(
          Link,
          t('page.format.link'),
          s.link !== null,
          () => {
            setHref(s.link ?? '');
            setBad(false);
            setMode('link');
          },
          keys('⌘K', 'Ctrl+K'),
        )}
        {colors && (
          <>
            <span className="page-toolbar-rule" aria-hidden />
            {mark(
              Highlighter,
              t('page.format.highlight'),
              s.highlight,
              () => chain().toggleHighlight().run(),
              keys('⇧⌘H', 'Ctrl+Shift+H'),
            )}
            <ToolButton
              icon={Baseline}
              label={t('page.format.color')}
              active={s.color !== null}
              onClick={() => setMode('color')}
              tone={s.color}
            />
          </>
        )}
      </div>
    );
  }

  // A portal in document.body: it takes the colors of the page it formats, as the slash menu does.
  const { style: themeVars, ...themeAttrs } = (box && editorTheme(editor)) || { style: {} };
  return createPortal(
    box ? (
      <div
        className="page-toolbar-anchor"
        {...themeAttrs}
        style={{
          ...themeVars,
          left: box.left + shift,
          top: box.top,
          translate: box.below ? '-50% 0' : '-50% -100%',
        }}
      >
        <AnimatePresence>
          {open && (
            <motion.div
              key="toolbar"
              ref={bar}
              role="toolbar"
              aria-label={t('page.format.toolbar')}
              data-format-toolbar=""
              className="page-toolbar"
              style={{ transformOrigin: box.below ? '50% 0' : '50% 100%' }}
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: box.below ? -4 : 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                reduce
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.96, transition: { duration: DUR_FAST } }
              }
              transition={{ type: 'spring', stiffness: 560, damping: 36, mass: 0.6 }}
              onPointerDown={() => {
                within.current = true;
              }}
              onPointerUp={() => {
                within.current = false;
              }}
              // The editor keeps the focus and its selection, except for the link field.
              onMouseDown={(e) => {
                if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
              }}
            >
              <motion.div
                key={mode}
                initial={reduce ? false : { opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: DUR_FAST, ease: EASE_OUT }}
              >
                {body}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    ) : null,
    document.body,
  );
}

/** The colors of the page the editor is on (null on the library's own colors). */
function editorTheme(editor: Editor): PageTheme | null {
  try {
    return pageTheme(editor.view.dom);
  } catch {
    // The view is not mounted yet.
    return null;
  }
}

function ToolButton({
  icon: Icon,
  label,
  active,
  onClick,
  submit,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick?: () => void;
  submit?: boolean;
  tone?: string | null;
}) {
  return (
    <Tip label={label} side="top">
      <button
        type={submit ? 'submit' : 'button'}
        aria-label={label}
        aria-pressed={active === undefined ? undefined : active}
        data-active={active ? '' : undefined}
        className={cn('page-toolbar-button')}
        onClick={onClick}
        style={tone ? { color: toneColor(tone) ?? undefined } : undefined}
      >
        <Icon className="size-4" strokeWidth={2.1} aria-hidden />
      </button>
    </Tip>
  );
}

// The inspector's Format tab (WP-10.15, ADR-0013 §3 "Format (when text is focused)"; Craft's
// Format rail): the text block in use, from `usePage().activeTextEditor`. Its style, each tile
// drawn in that style; lists and decorations; bold, italic, strike, code, a link and clearing;
// alignment; the text color and highlight, on the selection, or on the whole block when nothing
// is selected. Without a text block in use it says how to get one.
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  CornerDownLeft,
  Italic,
  Link,
  RemoveFormatting,
  Strikethrough,
  Type,
  Unlink,
  type LucideIcon,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { textStyle } from '../blocks/TextBlock';
import { usePage } from '../context';
import { stylePatch } from '../editor/actions';
import { HEX } from '../editor/extensions';
import { normalizeHref } from '../editor/FormatToolbar';
import { TextSwatches, WashSwatches } from '../editor/Swatches';
import { textIcon, type TextStyle } from './inserts';
import { easeOut } from '@/ui/kit/motion';
import { Tip } from '@/ui/kit/popover';

const TYPE_STYLES: readonly TextStyle[] = [
  'title',
  'subtitle',
  'heading',
  'strong',
  'body',
  'caption',
];
const LISTS: readonly TextStyle[] = ['todo', 'bullet', 'number'];
const DECORATIONS: readonly TextStyle[] = ['quote', 'callout'];
const ALIGNS = [
  { id: 'left', icon: AlignLeft, label: 'page.format.alignLeft' },
  { id: 'center', icon: AlignCenter, label: 'page.format.alignCenter' },
  { id: 'right', icon: AlignRight, label: 'page.format.alignRight' },
] as const;

type Chain = ReturnType<Editor['chain']>;

export function FormatPanel() {
  const { activeTextEditor } = usePage();
  if (!activeTextEditor) {
    return (
      <div className="grid place-items-center px-6 py-16 text-center">
        <span className="page-format-empty" aria-hidden>
          <Type className="size-5" />
        </span>
        <p className="mt-3 text-[13px] font-medium text-ink">{t('page.format.noneTitle')}</p>
        <p className="mt-1 max-w-[220px] text-[12.5px] text-muted">
          {t('page.inspector.formatNone')}
        </p>
      </div>
    );
  }
  return (
    <Panel
      key={activeTextEditor.blockId}
      blockId={activeTextEditor.blockId}
      editor={activeTextEditor.editor}
    />
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="px-4 pb-4">
      <h3 className="page-inspector-heading">{title}</h3>
      {children}
    </section>
  );
}

function Panel({ blockId, editor }: { blockId: string; editor: Editor }) {
  const { page, run } = usePage();
  const reduce = useReducedMotion();
  const block = page.byId.get(blockId);
  const props = block?.props ?? {};
  const style = textStyle(props);
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      empty: e.state.selection.empty,
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link') ? String(e.getAttributes('link').href ?? '') : null,
      highlight: e.isActive('highlight'),
      wash: (e.getAttributes('highlight').color as string | undefined) ?? null,
      color: (e.getAttributes('textStyle').color as string | undefined) ?? null,
    }),
  });
  const [href, setHref] = useState('');
  const [bad, setBad] = useState(false);
  useEffect(() => setHref(s.link ?? ''), [s.link]);

  const update = (patch: Record<string, unknown>) =>
    void run((ed) => ed.updateBlock(blockId, patch));
  const setStyle = (next: TextStyle) => update(stylePatch(next, props));
  const toggle = (next: TextStyle) => setStyle(style === next ? 'body' : next);
  const chain = () => editor.chain().focus();
  /** Runs `fn` on the selection, or on the whole block when nothing is selected. */
  const onText = (fn: (c: Chain) => Chain) => {
    const { from, to, empty } = editor.state.selection;
    if (!empty) return void fn(chain()).run();
    const end = editor.state.doc.content.size - 1;
    void fn(chain().setTextSelection({ from: 1, to: end }))
      .setTextSelection({ from, to })
      .run();
  };
  const blockColor = typeof props.color === 'string' && HEX.test(props.color) ? props.color : null;
  const align = props.align === 'center' || props.align === 'right' ? props.align : 'left';

  const markButton = (Icon: LucideIcon, label: string, active: boolean, act: () => void) => (
    <Tip label={label}>
      <button
        type="button"
        className="page-format-mark pressable"
        aria-label={label}
        aria-pressed={active}
        onClick={act}
      >
        <Icon className="size-4" strokeWidth={2.1} aria-hidden />
      </button>
    </Tip>
  );

  const applyLink = () => {
    const next = normalizeHref(href);
    if (href.trim() && !next) return setBad(true);
    if (next) chain().extendMarkRange('link').setLink({ href: next }).run();
    else chain().extendMarkRange('link').unsetLink().run();
  };

  return (
    <motion.div
      className="pt-1"
      data-format-panel={blockId}
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={easeOut}
    >
      <Section title={t('page.format.styles')}>
        <div
          className="grid grid-cols-2 gap-1.5"
          role="radiogroup"
          aria-label={t('page.format.styles')}
        >
          {TYPE_STYLES.map((st) => (
            <button
              key={st}
              type="button"
              role="radio"
              aria-checked={style === st}
              className={cn('page-format-style', `page-format-style-${st}`)}
              onClick={() => setStyle(st)}
            >
              {t(`page.text.${st}`)}
            </button>
          ))}
        </div>
      </Section>
      <Section title={t('page.format.lists')}>
        <div className="grid grid-cols-3 gap-1.5">
          {LISTS.map((st) => (
            <StyleToggle key={st} style={st} active={style === st} onClick={() => toggle(st)} />
          ))}
        </div>
      </Section>
      <Section title={t('page.format.decorations')}>
        <div className="grid grid-cols-2 gap-1.5">
          {DECORATIONS.map((st) => (
            <StyleToggle key={st} style={st} active={style === st} onClick={() => toggle(st)} />
          ))}
        </div>
      </Section>
      <Section title={t('page.format.marks')}>
        <div className="page-format-bar" role="group" aria-label={t('page.format.marks')}>
          {markButton(Bold, t('page.format.bold'), s.bold, () => onText((c) => c.toggleBold()))}
          {markButton(Italic, t('page.format.italic'), s.italic, () =>
            onText((c) => c.toggleItalic()),
          )}
          {markButton(Strikethrough, t('page.format.strike'), s.strike, () =>
            onText((c) => c.toggleStrike()),
          )}
          {markButton(Code, t('page.format.code'), s.code, () => onText((c) => c.toggleCode()))}
          {markButton(RemoveFormatting, t('page.format.clear'), false, () => {
            onText((c) => c.unsetAllMarks());
            if (blockColor) update({ color: null });
          })}
        </div>
        <form
          className="page-format-link mt-2"
          data-invalid={bad ? '' : undefined}
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <Link className="size-4 shrink-0 text-muted" aria-hidden />
          <input
            value={href}
            onChange={(e) => {
              setHref(e.target.value);
              setBad(false);
            }}
            disabled={s.empty && !s.link}
            placeholder={t('page.format.linkPlaceholder')}
            aria-label={t('page.format.link')}
            aria-invalid={bad || undefined}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted disabled:cursor-not-allowed"
          />
          {s.link ? (
            <Tip label={t('page.format.linkRemove')}>
              <button
                type="button"
                className="page-format-mini pressable"
                aria-label={t('page.format.linkRemove')}
                onClick={() => chain().extendMarkRange('link').unsetLink().run()}
              >
                <Unlink className="size-3.5" aria-hidden />
              </button>
            </Tip>
          ) : (
            <Tip label={t('page.format.linkApply')}>
              <button
                type="submit"
                className="page-format-mini pressable"
                disabled={!href.trim()}
                aria-label={t('page.format.linkApply')}
              >
                <CornerDownLeft className="size-3.5" aria-hidden />
              </button>
            </Tip>
          )}
        </form>
        {bad && (
          <p className="mt-1.5 text-[12px] text-danger" role="alert">
            {t('page.format.linkBad')}
          </p>
        )}
      </Section>
      <Section title={t('page.format.align')}>
        <div className="page-format-bar" role="radiogroup" aria-label={t('page.format.align')}>
          {ALIGNS.map(({ id, icon: Icon, label }) => (
            <Tip key={id} label={t(label)}>
              <button
                type="button"
                role="radio"
                aria-checked={align === id}
                className="page-format-mark pressable flex-1"
                aria-label={t(label)}
                onClick={() => update({ align: id === 'left' ? null : id })}
              >
                <Icon className="size-4" aria-hidden />
              </button>
            </Tip>
          ))}
        </div>
      </Section>
      <Section title={t('page.format.colorTitle')}>
        <TextSwatches
          value={s.empty ? blockColor : s.color}
          onPick={(hex) => {
            if (s.empty) update({ color: hex });
            else if (hex) chain().setColor(hex).run();
            else chain().unsetColor().run();
          }}
        />
        <p className="mt-2 text-[11.5px] text-muted">
          {s.empty ? t('page.format.wholeBlock') : t('page.format.selection')}
        </p>
      </Section>
      <Section title={t('page.format.highlightTitle')}>
        <WashSwatches
          value={s.wash}
          active={s.highlight}
          onPick={(hex) =>
            onText((c) => (hex ? c.setHighlight({ color: hex }) : c.unsetHighlight()))
          }
        />
      </Section>
    </motion.div>
  );
}

function StyleToggle({
  style,
  active,
  onClick,
}: {
  style: TextStyle;
  active: boolean;
  onClick(): void;
}) {
  const Icon = textIcon(style);
  return (
    <button type="button" className="page-format-toggle" aria-pressed={active} onClick={onClick}>
      <Icon className="size-[18px]" strokeWidth={1.9} aria-hidden />
      <span className="truncate">{t(`page.text.${style}`)}</span>
    </button>
  );
}

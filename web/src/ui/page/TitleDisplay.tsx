// A collection's styled title (2026-11-21, mockups E, F and G): on its page, and wherever the
// collection is named large (Home cards, children strips, collection blocks, All collections'
// piles, the rail flyout's first row).
//
// On the page the title stays an InlineText textarea (rename in place, as before). With a title
// style, an aria-hidden copy of the text lies over it in the same grid cell and draws the style:
// gradients, outlines, extrusion and the intros need a real text element, which a textarea is
// not. The textarea's text is transparent until it has focus; then the copy hides and the
// textarea shows the text in the title's face in one plain colour. With no title style the title
// is exactly as before.
//
// Intros (title_intro.ts) play on the copy, once per collection per tab session, and once after a
// change in the editor; never while the title is edited, and never under reduced motion, where
// the title shows its last frame.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import type { TitleStyle } from '@/core/page/identity_props';
import { readTitleStyle } from '@/core/page/identity_props';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useShellLook } from '@/ui/home/useShellLook';
import { IconPicker } from '@/ui/library/IconPicker';
import { IconTile, useCollectionIcon } from '@/ui/look/CollectionIcon';
import { useLibraryGround, useReducedMotionPref } from '@/ui/look/scheme';
import { titleTypeCss, useTitleFont } from '@/ui/look/title_fonts';
import { usePage } from './context';
import { InlineText } from './InlineText';
import {
  editColor,
  paintOn,
  titleContrast,
  titleCss,
  titlePaint,
  titleSize,
  type TitleCss,
} from './style/title_looks';
import { TitleStyleButton } from './style/TitleStyleEditor';
import {
  INTRO,
  inkBleedFrame,
  introDuration,
  introKind,
  onIntroReplay,
  replayIntro,
  splitLetters,
  splitWords,
  takeIntro,
  type IntroKind,
} from './title_intro';
import '@/styles/title_style.css';

// -- small surfaces -----------------------------------------------------------------------------

export interface StyledTitleProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  collectionId: string;
  name: string;
  /** Font size in px; omit to keep the surface's own (its CSS class). */
  size?: number;
  /**
   * The colour behind the name (`#rrggbb`): the title's colours are made to read on it, at 4.5:1
   * (these names are small text), or 3:1 when `size` makes it large text. Default: the library's
   * surface.
   */
  ground?: string;
}

/**
 * A collection's name in its title style, without effects that need room (extrude, shadow) and
 * without an intro: Home cards, children strips, collection blocks, piles, the rail flyout. With
 * no title style it is a plain span, so the surface's own CSS (and `style`) shows as before. It
 * loads the title's face.
 */
export function StyledTitle({
  collectionId,
  name,
  size,
  ground,
  className,
  style,
  ...rest
}: StyledTitleProps) {
  const look = useShellLook(collectionId, name);
  const library = useLibraryGround();
  const titleStyle = look.titleStyle;
  useTitleFont(titleStyle);
  const sized = size !== undefined ? { fontSize: size } : undefined;
  if (!titleStyle) {
    return (
      <span {...rest} className={className} style={{ ...style, ...sized }}>
        {name}
      </span>
    );
  }
  const g = ground ?? library.color;
  const ratio = titleContrast(size, titleStyle.weight);
  const css = titleCss(titleStyle, paintOn(titlePaint(titleStyle, g), g, ratio), 'card');
  return (
    <span
      {...rest}
      className={cn('ts-styled', className)}
      data-title-styled=""
      data-paint={css['data-paint']}
      data-effect={css['data-effect']}
      style={{ ...style, ...css.style, ...sized }}
    >
      {name}
    </span>
  );
}

// -- the page's title ---------------------------------------------------------------------------

const sameStyle = (a: TitleStyle | null | undefined, b: TitleStyle | null | undefined) =>
  JSON.stringify(readTitleStyle(a) ?? null) === JSON.stringify(readTitleStyle(b) ?? null);

/** How long after the editor's last change the intro replays (a burst of changes plays once). */
const REPLAY_AFTER = 600;

/**
 * The collection page's title: its icon (the identity mark, in place of the dot), the name to
 * rename in place, drawn in the title style, and the "Aa" button that opens the editor.
 */
export function PageTitle({ name, onRename }: { name: string; onRename(name: string): void }) {
  const { collectionId, style, run, whenPage } = usePage();
  const library = useLibraryGround();
  const ground = style.docColor ?? library.color;
  const icon = useCollectionIcon(collectionId, name);
  const tileRef = useRef<HTMLSpanElement>(null);
  // The picker opens from the (aria-hidden) tile: when it closes, the focus goes to the title
  // beside it rather than falling to the document.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [picker, setPicker] = useState(false);
  // What the editor shows before the page does: a slider being dragged, a change being written.
  const [preview, setPreview] = useState<{ style: TitleStyle | null } | null>(null);
  const shown = preview ? preview.style : style.titleStyle;
  const fontReady = useTitleFont(shown);
  const [editing, setEditing] = useState(false);
  const replayTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(replayTimer.current), []);

  const write = (next: TitleStyle | null) => {
    const mine = { style: next };
    // This view has had its first look at the title: the change plays its intro once, through the
    // replay below, not also as a first play when the new style mounts the styled copy.
    takeIntro(collectionId);
    setPreview(mine);
    void run(async (ed) => {
      await ed.setStyle({ title_style: next });
      return true;
    })
      .then((ok) => ok && whenPage((p) => sameStyle(p.style.titleStyle, next), 1500))
      .finally(() => setPreview((now) => (now === mine ? null : now)));
    clearTimeout(replayTimer.current);
    replayTimer.current = setTimeout(() => replayIntro(collectionId), REPLAY_AFTER);
  };

  const paint = shown ? titlePaint(shown, ground) : null;
  const css = shown && paint ? titleCss(shown, paint, 'page') : null;
  // The textarea (and its sizing copy) in the title's face; while edited, in one plain colour.
  const edit = paint ? editColor(paint) : null;
  const type: CSSProperties | undefined = shown
    ? { ...titleTypeCss(shown), ...(edit ? { color: edit } : {}) }
    : undefined;
  // Its size step, stepped down for a long name when Fit is on (WP-10.73); none: as before.
  const size = shown ? titleSize(shown, name) : null;

  return (
    <div
      className="ts-row"
      data-balance={size?.balance ? '' : undefined}
      style={size ? ({ '--ts-fs': size.fontSize } as CSSProperties) : undefined}
    >
      <h1 className="page-title-wrap">
        {/* The identity mark; a click opens the icon picker (the sidebar row's menu is the
            keyboard path, so the tile is not a tab stop of its own). */}
        <span
          ref={tileRef}
          className="page-title-icon"
          aria-hidden
          data-identity-mark=""
          onClick={() => setPicker(true)}
        >
          <IconTile icon={icon.icon} colors={{ fg: icon.fg, bg: icon.bg }} size={30} name={name} />
        </span>
        <IconPicker
          collectionId={collectionId}
          name={name}
          open={picker}
          onOpenChange={setPicker}
          anchor={tileRef}
          returnFocus={titleRef}
        />
        <InlineText
          ref={titleRef}
          value={name}
          required
          aria-label={t('page.title')}
          maxLength={120}
          onCommit={onRename}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          className="page-title"
          style={type}
          wrapClassName={cn('min-w-0', css && 'ts-field')}
          overlay={
            css && shown
              ? (text) => (
                  <TitleOverlay
                    collectionId={collectionId}
                    text={text}
                    titleStyle={shown}
                    css={css}
                    editing={editing}
                    ready={fontReady}
                  />
                )
              : undefined
          }
        />
      </h1>
      <TitleStyleButton
        name={name}
        stored={shown}
        ground={ground}
        pageFont={style.font}
        onPreview={(s) => setPreview(s === undefined ? null : { style: s })}
        onWrite={write}
        onReplay={() => replayIntro(collectionId)}
      />
    </div>
  );
}

interface Play {
  n: number;
  kind: IntroKind;
  text: string;
}

/** The styled copy over the title's textarea, and its intro. */
export function TitleOverlay({
  collectionId,
  text,
  titleStyle,
  css,
  editing,
  ready = true,
  className = 'page-title',
}: {
  collectionId: string;
  text: string;
  titleStyle: TitleStyle;
  css: TitleCss;
  editing: boolean;
  /** The title's face can be drawn: the first intro waits for it, so the face does not swap. */
  ready?: boolean;
  className?: string;
}) {
  const reduce = useReducedMotionPref();
  const kind = introKind(titleStyle, text);
  const box = useRef<HTMLSpanElement>(null);
  // The longest line's width (--ts-text-w): a gradient spans it and the underline is as long, not
  // the whole column (a short name, or balanced lines, are narrower than their box).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const words = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE);
      if (!words.length) return;
      const range = document.createRange();
      // (jsdom has no layout: nothing to measure.)
      if (typeof range.getBoundingClientRect !== 'function') return;
      range.setStartBefore(words[0]);
      range.setEndAfter(words[words.length - 1]);
      const w = range.getBoundingClientRect().width;
      if (w > 0) el.style.setProperty('--ts-text-w', `${Math.ceil(w)}px`);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [text, css]);
  const [play, setPlay] = useState<Play | null>(null);
  const live = useRef({ kind, text, reduce, editing, ready });
  live.current = { kind, text, reduce, editing, ready };
  // A replay asked for while the face was still loading: it starts once the face is ready.
  const replayWanted = useRef(false);
  const startNow = () => {
    const now = live.current;
    if (!now.kind || now.reduce || now.editing) return;
    setPlay((p) => ({ n: (p?.n ?? 0) + 1, kind: now.kind!, text: now.text }));
  };

  // The first time the page shows the title in this tab. Seen counts even with no intro, while
  // edited or under reduced motion, so a later change in the editor plays only through a replay.
  useEffect(() => {
    if (kind && !ready) return;
    if (takeIntro(collectionId)) startNow();
    // Only when the collection, its intro or its face's readiness changes; a replay comes
    // through onIntroReplay.
  }, [collectionId, kind, ready]);

  // Once more after a change in the editor, in the title's face (as the first play).
  useEffect(
    () =>
      onIntroReplay((id) => {
        if (id !== collectionId) return;
        if (!live.current.ready) {
          replayWanted.current = true;
          return;
        }
        startNow();
      }),
    [collectionId],
  );
  useEffect(() => {
    if (!ready || !replayWanted.current) return;
    replayWanted.current = false;
    startNow();
  }, [ready]);

  // To its last frame when it is done, or at once when the title is edited or changes.
  const playing =
    play && !editing && !reduce && play.text === text && play.kind === kind ? play : null;
  useEffect(() => {
    if (!play) return;
    if (!playing) {
      setPlay(null);
      return;
    }
    const timer = setTimeout(() => setPlay(null), introDuration(play.kind, play.text) + 80);
    return () => clearTimeout(timer);
  }, [play, playing]);

  const gradient = css['data-paint'] === 'gradient' ? (css.style.backgroundImage as string) : null;
  let body: ReactNode = text;
  if (playing && playing.kind !== 'underline') {
    body = <IntroPieces key={playing.n} play={playing} gradient={gradient} />;
  }
  return (
    <span
      ref={box}
      aria-hidden
      className={cn(
        'ts-overlay ts-styled pointer-events-none col-start-1 row-start-1 break-words whitespace-pre-wrap select-none',
        className,
      )}
      data-title-overlay=""
      data-title-styled=""
      data-paint={css['data-paint']}
      data-effect={css['data-effect']}
      data-intro={kind ?? undefined}
      data-intro-state={playing ? 'playing' : 'done'}
      style={css.style}
    >
      {body}
      {kind === 'underline' && (
        <svg
          key={playing ? playing.n : 'rest'}
          className="ts-underline"
          viewBox="0 0 250 18"
          preserveAspectRatio="none"
          aria-hidden
          focusable={false}
        >
          <path d="M3 12c40-8 86-9 128-5 42 4 80 4 115-4" pathLength={1} />
        </svg>
      )}
    </span>
  );
}

/**
 * The title split for its intro: words (ink bleed, word rise), letters (blur in) or one piece
 * (ink drying). A gradient is drawn on each piece, sized and placed as on the whole title, so it
 * does not move when the pieces join again.
 */
function IntroPieces({ play, gradient }: { play: Play; gradient: string | null }) {
  const root = useRef<HTMLSpanElement>(null);
  const uid = `ts${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const words = useMemo(() => splitWords(play.text), [play.text]);
  // Each letter's place in the title, for its delay (blur in).
  const firsts = useMemo(() => {
    let n = 0;
    return words.map((w) => {
      const at = n;
      n += splitLetters(w).length;
      return at;
    });
  }, [words]);

  useLayoutEffect(() => {
    if (!gradient) return;
    const box = root.current?.parentElement;
    if (!box) return;
    // As wide as the whole title's gradient (--ts-text-w), so nothing moves when the pieces join.
    const w = parseFloat(box.style.getPropertyValue('--ts-text-w')) || box.offsetWidth;
    const h = box.offsetHeight;
    for (const el of box.querySelectorAll<HTMLElement>('.ts-piece')) {
      let x = 0;
      let y = 0;
      for (
        let n: HTMLElement | null = el;
        n && n !== box;
        n = n.offsetParent as HTMLElement | null
      ) {
        x += n.offsetLeft;
        y += n.offsetTop;
      }
      el.style.backgroundImage = gradient;
      el.style.backgroundSize = `${w}px ${h}px`;
      el.style.backgroundPosition = `${-x}px ${-y}px`;
    }
  }, [gradient]);

  // Ink bleed: each word's noise and blur ease to nothing, a frame at a time.
  useEffect(() => {
    if (play.kind !== 'ink-bleed') return;
    const box = root.current;
    if (!box || typeof requestAnimationFrame !== 'function') return;
    const size = parseFloat(getComputedStyle(box).fontSize) || 48;
    const t0 = performance.now();
    let frame = 0;
    const step = (now: number) => {
      let all = true;
      words.forEach((_, i) => {
        const f = inkBleedFrame(now - t0, i);
        all &&= f.done;
        box
          .querySelector(`#${uid}-d${i}`)
          ?.setAttribute('scale', String((f.displace * size).toFixed(2)));
        box
          .querySelector(`#${uid}-b${i}`)
          ?.setAttribute('stdDeviation', String((f.blur * size).toFixed(2)));
        const piece = box.querySelector<HTMLElement>(`[data-piece="${i}"]`);
        if (piece) {
          piece.style.opacity = String(f.opacity);
          if (f.done) piece.style.filter = 'none';
        }
      });
      if (!all) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [play, uid, words]);

  if (play.kind === 'ink-drying') {
    return (
      <span ref={root} className="ts-piece ts-dry">
        {play.text}
      </span>
    );
  }

  const gap = (i: number) => (i < words.length - 1 ? ' ' : null);
  return (
    <span ref={root} className="ts-pieces">
      {play.kind === 'ink-bleed' && (
        <svg className="ts-defs" width="0" height="0" aria-hidden focusable={false}>
          {words.map((_, i) => (
            <filter key={i} id={`${uid}-f${i}`} x="-20%" y="-50%" width="140%" height="200%">
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.08"
                numOctaves={2}
                seed={7 + i * 13}
                result="noise"
              />
              <feDisplacementMap
                id={`${uid}-d${i}`}
                in="SourceGraphic"
                in2="noise"
                scale="50"
                xChannelSelector="R"
                yChannelSelector="G"
                result="moved"
              />
              <feGaussianBlur id={`${uid}-b${i}`} in="moved" stdDeviation="6" result="soft" />
              <feComponentTransfer in="soft">
                <feFuncA type="linear" slope="5" intercept="-1.4" />
              </feComponentTransfer>
            </filter>
          ))}
        </svg>
      )}
      {words.map((word, i) => {
        if (play.kind === 'ink-bleed') {
          return (
            <span key={i}>
              <span
                className="ts-piece ts-bleed"
                data-piece={i}
                style={{ filter: `url(#${uid}-f${i})`, opacity: 0 }}
              >
                {word}
              </span>
              {gap(i)}
            </span>
          );
        }
        if (play.kind === 'word-rise') {
          return (
            <span key={i}>
              <span className="ts-mask">
                <span
                  className="ts-piece ts-rise"
                  style={{ animationDelay: `${i * INTRO.wordRise.stagger}ms` }}
                >
                  {word}
                </span>
              </span>
              {gap(i)}
            </span>
          );
        }
        // blur-in
        return (
          <span key={i}>
            <span className="ts-word">
              {splitLetters(word).map((ch, j) => (
                <span
                  key={j}
                  className="ts-piece ts-letter"
                  style={{ animationDelay: `${(firsts[i] + j) * INTRO.blurIn.stagger}ms` }}
                >
                  {ch}
                </span>
              ))}
            </span>
            {gap(i)}
          </span>
        );
      })}
    </span>
  );
}

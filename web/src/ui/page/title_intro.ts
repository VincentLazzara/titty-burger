// A styled title's intro (2026-11-21; the user: "Could have cool intro animatiosn like this:
// https://inkbleed.framer.website or this https://svg-draw.framer.website/"; mockup F): what plays,
// for how long, and when. An intro plays once per collection per tab session, the first time its
// page shows the title; it replays once after a change from the title style editor; never while
// the title is being edited, and never under reduced motion (the title shows its last frame).
// The pure parts are here; TitleDisplay.tsx draws them.
import type { TitleIntro, TitleStyle } from '@/core/page/identity_props';

/** What an intro draws, after its fallbacks. */
export type IntroKind = Exclude<TitleIntro, 'none'>;

/** Timings (ms), as the approved mockup plays them. */
export const INTRO = {
  /** Ink bleed: each word's noise and blur ease to nothing over this long, this far apart. */
  inkBleed: { duration: 1600, stagger: 140 },
  inkDrying: { duration: 1800 },
  wordRise: { duration: 900, stagger: 120 },
  underline: { duration: 900, delay: 350 },
  blurIn: { duration: 700, stagger: 40 },
} as const;

/** Blur repaints every frame: longer titles rise by word instead (the mockup's note). */
export const BLUR_IN_MAX = 40;

/**
 * The intro a title plays: none without one; Ink drying needs Fraunces' Soft and Wonk axes (any
 * other face blurs in); Blur in on a title longer than 40 letters rises by word.
 */
export function introKind(style: TitleStyle | null | undefined, text: string): IntroKind | null {
  const intro = style?.intro;
  if (!intro || intro === 'none' || !text.trim()) return null;
  let kind: IntroKind = intro;
  if (kind === 'ink-drying' && style?.font !== 'fraunces') kind = 'blur-in';
  if (kind === 'blur-in' && [...text].length > BLUR_IN_MAX) kind = 'word-rise';
  return kind;
}

/** The words of a title, as they wrap (runs of spaces between them are one). */
export function splitWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** The letters of a word, as people see them (an emoji or an accented letter is one). */
export function splitLetters(word: string): string[] {
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Seg)
    return [...new Seg(undefined, { granularity: 'grapheme' }).segment(word)].map((s) => s.segment);
  return [...word];
}

/** How long an intro runs from its start to its last frame, in ms. */
export function introDuration(kind: IntroKind, text: string): number {
  const words = Math.max(1, splitWords(text).length);
  switch (kind) {
    case 'ink-bleed':
      return INTRO.inkBleed.duration + (words - 1) * INTRO.inkBleed.stagger;
    case 'ink-drying':
      return INTRO.inkDrying.duration;
    case 'word-rise':
      return INTRO.wordRise.duration + (words - 1) * INTRO.wordRise.stagger;
    case 'underline':
      return INTRO.underline.delay + INTRO.underline.duration;
    case 'blur-in': {
      const letters = splitWords(text).reduce((n, w) => n + splitLetters(w).length, 0);
      return INTRO.blurIn.duration + Math.max(0, letters - 1) * INTRO.blurIn.stagger;
    }
  }
}

const easeOut = (p: number) => 1 - (1 - p) ** 3;

/**
 * One frame of a word's ink bleed, `elapsed` ms after the intro started: how far the noise
 * displaces it (a share of its font size), its blur (px at a 64 px title, scaled the same way),
 * and its opacity. All three reach their rest (0, 0, 1) at the word's end.
 */
export function inkBleedFrame(
  elapsed: number,
  word: number,
): { displace: number; blur: number; opacity: number; done: boolean } {
  const { duration, stagger } = INTRO.inkBleed;
  const p = Math.min(1, Math.max(0, (elapsed - word * stagger) / duration));
  const left = 1 - easeOut(p);
  return {
    displace: 1.1 * left,
    blur: 0.14 * left,
    opacity: Math.min(1, p / 0.3),
    done: p >= 1,
  };
}

// -- when an intro plays ------------------------------------------------------------------------

const seen = new Set<string>();

/**
 * Whether the page's title plays its intro now: once per collection in this tab's session (the
 * first time the page shows it). Marks it played.
 */
export function takeIntro(collectionId: string): boolean {
  if (seen.has(collectionId)) return false;
  seen.add(collectionId);
  return true;
}

type Listener = (collectionId: string) => void;
const listeners = new Set<Listener>();

/** Asks the collection's title to play its intro once more (after a change in the editor). */
export function replayIntro(collectionId: string): void {
  seen.add(collectionId);
  for (const l of [...listeners]) l(collectionId);
}

export function onIntroReplay(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For tests: forget which titles have played. */
export function resetIntros(): void {
  seen.clear();
}

// The motion vocabulary (R-55, 07 §3) for Motion: the same three durations and two easings as the
// CSS tokens --dur-fast, --dur, --dur-slow, --ease-out and --ease-spring in styles.css. Motion
// takes seconds and bezier arrays, so they are repeated here; keep the two in step.
import type { Transition } from 'motion/react';

/** Color, and the opacity of small things. */
export const DUR_FAST = 0.12;
/** Transform and opacity. */
export const DUR = 0.2;
/** Layout and panels. */
export const DUR_SLOW = 0.36;

export const EASE_OUT = [0.22, 1, 0.36, 1] as const;
export const EASE_SPRING = [0.34, 1.56, 0.64, 1] as const;

/** A transform or fade: --dur on --ease-out. */
export const easeOut: Transition = { duration: DUR, ease: EASE_OUT };
/** A layout change or a panel: --dur-slow on --ease-out. */
export const easeLayout: Transition = { duration: DUR_SLOW, ease: EASE_OUT };

/** The same tokens for the Web Animations API (`el.animate`), which takes ms and CSS easings. */
export const MS_FAST = 120;
export const MS = 200;
export const MS_SLOW = 360;
export const CSS_EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const CSS_EASE_SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

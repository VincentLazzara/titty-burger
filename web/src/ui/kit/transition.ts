// The theme toggle cross-fades (audit #56): the change runs inside a view transition where the
// browser has one, so light and dark blend over --dur instead of cutting. Without the API, or
// under reduced motion, the change happens at once. The change is flushed synchronously (the
// theme lands on <html> in a sync-lane effect), so the transition captures the new look. The
// fade's timing is in styles.css (::view-transition-old(root) / -new(root)).
import { flushSync } from 'react-dom';

interface ViewTransitionDocument {
  startViewTransition?: (update: () => void) => { finished: Promise<void> };
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** Runs `change` (a theme or preset switch) inside a cross-fade when the browser can. */
export function withThemeTransition(change: () => void): void {
  const doc = (typeof document === 'undefined' ? undefined : document) as
    (Document & ViewTransitionDocument) | undefined;
  if (!doc?.startViewTransition || reducedMotion()) {
    change();
    return;
  }
  let ran = false;
  const run = () => {
    ran = true;
    flushSync(change);
  };
  const root = doc.documentElement;
  root.dataset.themeFade = '';
  const done = () => {
    delete root.dataset.themeFade;
  };
  try {
    doc.startViewTransition(run).finished.then(done, done);
  } catch {
    done();
    if (!ran) change();
  }
}

// The screens before the library (starting, sign-in, "open in another tab") come before the
// user's preferences are read, so they used to show light whatever the user chose (audit #57).
// The look last applied to <html> (data-theme, data-preset) is remembered in this browser, and
// those screens put it back; with nothing remembered they follow the system.

const KEY = 'saver:look';

export interface StoredLook {
  theme: 'light' | 'dark';
  preset?: string;
}

interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function store(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The look remembered, or null. */
export function readLook(s: Store | null = store()): StoredLook | null {
  try {
    const raw = s?.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredLook>;
    if (v.theme !== 'light' && v.theme !== 'dark') return null;
    return { theme: v.theme, ...(typeof v.preset === 'string' ? { preset: v.preset } : {}) };
  } catch {
    return null;
  }
}

/** Remembers the look <html> has now (nothing when it has none yet). */
export function rememberLook(root: HTMLElement, s: Store | null = store()): void {
  const theme = root.dataset.theme;
  if (theme !== 'light' && theme !== 'dark') return;
  const look: StoredLook = {
    theme,
    ...(root.dataset.preset ? { preset: root.dataset.preset } : {}),
  };
  try {
    s?.setItem(KEY, JSON.stringify(look));
  } catch {
    // A private window or blocked storage: the screens follow the system.
  }
}

/** Puts the remembered look (or the system's shade) on <html> unless the app has set one. */
export function restoreLook(
  root: HTMLElement,
  systemDark: boolean,
  s: Store | null = store(),
): void {
  if (root.dataset.theme) return;
  const look = readLook(s) ?? { theme: systemDark ? 'dark' : 'light' };
  root.dataset.theme = look.theme;
  if (look.preset) root.dataset.preset = look.preset;
}

/** Remembers every look the app applies from now on. */
export function watchLook(root: HTMLElement, s: Store | null = store()): () => void {
  rememberLook(root, s);
  if (typeof MutationObserver === 'undefined') return () => undefined;
  const watch = new MutationObserver(() => rememberLook(root, s));
  watch.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-preset'] });
  return () => watch.disconnect();
}

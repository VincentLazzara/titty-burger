// "Install Saver as an app" in the account menu (R-53, 07 §4.11; contract C15): shown only while
// the browser offers an install (its `beforeinstallprompt`), so it is hidden where installing is
// not possible (Firefox on the desktop), once the app is installed, and inside the installed
// app's own window. The prompt is caught from page load (main.tsx calls listenForInstall), since
// the browser fires it once, often before the menu exists.
import { MonitorDown } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { MenuItem } from '@/ui/kit/menu';

/** The browser's install offer (Chromium's BeforeInstallPromptEvent). */
export interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

/** True inside the installed app's window. */
export function standalone(win: Window = window): boolean {
  return (
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    win.matchMedia?.('(display-mode: window-controls-overlay)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Keeps the browser's install offer for the menu; forgets it once the app is installed. */
export function listenForInstall(win: Window = window): () => void {
  const onOffer = (e: Event) => {
    e.preventDefault(); // the menu offers it instead of the browser's mini bar
    offer = e as InstallPrompt;
    changed();
  };
  const onInstalled = () => {
    offer = null;
    changed();
  };
  win.addEventListener('beforeinstallprompt', onOffer);
  win.addEventListener('appinstalled', onInstalled);
  return () => {
    win.removeEventListener('beforeinstallprompt', onOffer);
    win.removeEventListener('appinstalled', onInstalled);
  };
}

/** The current offer, or null when installing is not offered here. */
export function installOffer(): InstallPrompt | null {
  return offer && !standalone() ? offer : null;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Shows the browser's install dialog; the offer is spent either way. */
export async function install(): Promise<boolean> {
  const current = offer;
  if (!current) return false;
  offer = null;
  changed();
  await current.prompt();
  return (await current.userChoice).outcome === 'accepted';
}

export function InstallItem() {
  const { notify } = useApp();
  const available = useSyncExternalStore(subscribe, () => installOffer() !== null);
  if (!available) return null;
  return (
    <MenuItem
      data-install-item
      onSelect={() =>
        void install().then((done) => done && notify(t('install.done'), { key: 'install' }))
      }
    >
      <MonitorDown />
      {t('install.item')}
    </MenuItem>
  );
}

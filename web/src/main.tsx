import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerServiceWorker } from './sw/register';
import { App } from './ui/app/App';
import { listenForInstall } from './ui/app/InstallItem';
import { installConsoleRing } from './lib/console_ring';
import './styles.css';

// "Report a problem" adds the last console errors; it starts listening before anything runs.
installConsoleRing();

// The browser offers an install once, often before the account menu exists (R-53).
listenForInstall();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Production builds only: the dev server never gets a service worker.
window.addEventListener(
  'load',
  () => void registerServiceWorker({ prod: import.meta.env.PROD, navigator }),
  { once: true },
);

// The service worker (WP-10.28, R-53, ADR-0015 §6), built to an unhashed same-origin /sw.js
// (vite.config.ts, as a classic script). It handles push and notification clicks only, through
// WP-10.26's push module: there is no fetch handler and no cache, so a deploy never serves stale
// code (the library's own local-first storage already works offline). A new worker takes over at
// once.
import './push';

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface WorkerScope {
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
}

const worker = self as unknown as WorkerScope;

worker.addEventListener('install', (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

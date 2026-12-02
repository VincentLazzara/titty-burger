// Registers the service worker (WP-10.28, R-53, ADR-0015 §6) in production builds only: the dev
// server (port 5176, signed in) must never get one. The worker at /sw.js (same origin, unhashed,
// `worker-src 'self'`) handles push and notification clicks only, with no fetch handler.
export const SERVICE_WORKER_URL = '/sw.js';

export interface RegisterEnv {
  prod: boolean;
  navigator: Pick<Navigator, 'serviceWorker'> | { serviceWorker?: undefined };
}

/** Registers /sw.js after load; resolves false when it is not registered (dev, or no support). */
export async function registerServiceWorker(env: RegisterEnv): Promise<boolean> {
  const sw = env.navigator.serviceWorker;
  if (!env.prod || !sw) return false;
  try {
    await sw.register(SERVICE_WORKER_URL, { scope: '/' });
    return true;
  } catch (error) {
    // The library works without it; only push needs it.
    console.warn('service worker', error);
    return false;
  }
}

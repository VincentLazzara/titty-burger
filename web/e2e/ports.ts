// The ports a web e2e run uses, all from one number (E2E_PORT), so runs side by side (parallel fix
// agents, 2026-11-29) never share one. Test code only.
//
//   E2E_PORT            the built library (vite preview), default 5175
//   E2E_FUNCTIONS_PORT  the local cutout function (cutout_function.ts), default E2E_PORT + 1000
//   WEB_LOCAL_PORT      `make web-local`, the prod copy's build (look-prod-copy.spec.ts), 5185
//
// Until round 2 the cutout function always listened on 5176, so two runs at once collided there,
// and `make web-local` held 5175, the default e2e port.

/** The port of the built library this run serves. */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 5175);
export const ORIGIN = `http://localhost:${E2E_PORT}`;

/** The port of this run's cutout function: its own, next to no other run's library or function. */
export const FUNCTIONS_PORT = Number(process.env.E2E_FUNCTIONS_PORT ?? E2E_PORT + 1000);
/** Where the e2e build calls its Edge Functions (harness.ts bakes it into the build and its CSP). */
export const FUNCTIONS_URL = `http://127.0.0.1:${FUNCTIONS_PORT}/functions/v1`;

/** `make web-local` (the Makefile's WEB_LOCAL_PORT has the same default). */
export const WEB_LOCAL_PORT = Number(process.env.WEB_LOCAL_PORT ?? 5185);
export const WEB_LOCAL_ORIGIN = `http://localhost:${WEB_LOCAL_PORT}`;

for (const [name, port] of [
  ['E2E_PORT', E2E_PORT],
  ['E2E_FUNCTIONS_PORT', FUNCTIONS_PORT],
  ['WEB_LOCAL_PORT', WEB_LOCAL_PORT],
] as const) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error(`${name} must be a port number from 1024 to 65535, not ${port}`);
}
if (FUNCTIONS_PORT === E2E_PORT) throw new Error('E2E_FUNCTIONS_PORT must differ from E2E_PORT');

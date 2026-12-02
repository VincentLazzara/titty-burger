# S2 — Firefox image acquisition (throwaway)

Write-up: `docs/spikes/S2-image-acquisition.md`.

- `ext/` — the spike extension (MV3 event page). Menu items "S2 request …" call `permissions.request` at the click; "S2 acquire image" runs routes 1, 2 and 4 for the clicked image. The toolbar button opens `runner.html`, which lists the results.
- `server.ts` — fixture server: HTTPS (self-signed, made with `openssl` at start) and HTTP, hosts `page.test`, `cdn.test`, `img.page.test`; logs the request headers of every image request.
- `lib.ts` — chrome-scope helpers over the harness's BiDi connection: menu click, permission prompt, event-page stop.
- `run.ts` — the runner. It uses the e2e launcher (`extension/e2e/firefox.ts`).

Needs Node 22.18 or later (TypeScript type stripping on by default) and the extension's `node_modules` (`pnpm install`).

```sh
node spikes/S2/run.ts            # about 3 minutes; writes spikes/S2/results/run-<date>-headless.json
REAL=0 node spikes/S2/run.ts     # skip the three real sites
HEADFUL=1 node spikes/S2/run.ts  # show Firefox
```

Manual checks (M1–M3 in the write-up):

```sh
pnpm --filter @saver/extension exec web-ext run --source-dir "$PWD/spikes/S2/ext" \
  --firefox /Applications/Firefox.app/Contents/MacOS/firefox
```

# S5 — auction access (throwaway)

Write-up: `docs/spikes/S5-auction-access.md`. Keep the request volume to a handful for each site. Do not loop.

## wkprobe (Mac WKWebView)

Loads one URL in a hidden WKWebView with a new `WKWebsiteDataStore(forIdentifier:)` and prints JSON: main-frame status and headers, cookie names, challenge markers, page globals, embedded JSON, field evidence and the page's GraphQL/XHR calls.

```sh
mkdir -p /tmp/saver-dd/WP-0.2-S5
xcrun swiftc -swift-version 5 -O -framework WebKit -framework AppKit \
  -o /tmp/saver-dd/WP-0.2-S5/wkprobe spikes/S5/wkprobe/main.swift
/tmp/saver-dd/WP-0.2-S5/wkprobe '<lot url>' --wait 10 --shot /tmp/x.png --dump /tmp/x.dump.json > /tmp/x.json
rm -rf ~/Library/WebKit/wkprobe   # delete the probe's data stores
```

`--visible` shows the window. `--dump` writes the full probe result, including captured GraphQL bodies. Keep outputs out of git (`spikes/S5/out/` is ignored).

## firefox-ext (event page)

Runs one request per site from the event page: HiBid GraphQL `GetLotDetails`, LiveAuctioneers lot HTML, Proxibid lot HTML. It also records the request headers, the names of the cookies sent and the cookie jar of each site. Edit `LOTS` in `background.js` to use open lots.

`run-event-page.mjs` starts Firefox through the e2e launcher (`extension/e2e/firefox.ts`; on macOS a Firefox started as a child process cannot read its profile), sets Total Cookie Protection on, installs the extension and runs the checks twice: in the new profile, then after one home-page visit of each site in a tab. About 9 requests. Output: `out/event-page-<time>.json`.

```sh
DRY=1 node spikes/S5/run-event-page.mjs  # setup check, no site request
node spikes/S5/run-event-page.mjs        # HEADFUL=1 shows the window
```

Manual path: load `firefox-ext` as a temporary add-on, click the toolbar button, then "Grant access and run".

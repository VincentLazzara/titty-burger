# Extension e2e tests

Puppeteer drives Firefox over WebDriver BiDi. Name test files `<name>.spec.ts`. Run them with `make test-e2e`. The local stack must run (`supabase start`) for tests that sign in.

`firefox.ts` finds Firefox in this order: `$FIREFOX_BIN`, `/Applications/Firefox.app` on macOS, then `firefox` on `PATH`. Set `HEADFUL=1` to show the browser window. `launchFirefox()` returns `{ browser, close() }`. Always call `close()`: it closes the browser, stops its processes and removes the temporary profile.

How Firefox starts:

- macOS: a Firefox that is a child process of the shell cannot read `~/Library/Application Support/Firefox` (macOS privacy protection) and exits with "Could not find profile folder". Started through LaunchServices it can. `firefox.ts` writes a temporary profile (`$TMPDIR/saver-firefox-*`) with the prefs Puppeteer writes (`createProfile` from `@puppeteer/browsers`), runs `open -n -a <Firefox.app> --stderr <profile>/firefox.log [--env MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1] --args --headless --no-remote --profile <profile> --remote-debugging-port 0 about:blank`, reads the port from `<profile>/WebDriverBiDiServer.json`, and connects with `puppeteer.connect` to `ws://127.0.0.1:<port>/session`. `close()` finds the processes by the profile directory name (`pgrep -f`), so it never touches another Firefox. If the test process exits without `close()`, an exit handler kills them.
- Linux (CI): `puppeteer.launch` starts Firefox as a child process.

`harness.ts`:

- builds the dev extension once per run (`vite build`: local stack, email and password sign-in). `SKIP_BUILD=1` uses the `dist/` that is there.
- `SAVER_E2E_DIST=<dir>` installs the build from `<dir>` instead of `dist/` (use it with `SKIP_BUILD=1` and a copy of `dist/`, so that a `vite build` that runs at the same time cannot change the files during a run).
- starts the fixture server (`fixtures/server.ts`, pages in `fixtures/pages/`) on `127.0.0.1` and a random port.
- launches Firefox with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` (BiDi refuses `moz-extension://` pages without it) and the pref `extensions.webextensions.uuids`, so the extension's `moz-extension://` host is known, then installs `dist/` as a temporary add-on.
- `openExtensionPage(path)` opens an extension page. Puppeteer gets no load event for extension pages, so the harness polls the document (`waitFor`).
- `startHarness({ prefs })` adds Firefox prefs (for example `network.dns.localDomains` for fixture host names).
- `restart({ kill, beforeInstall })` ends Firefox (`kill: true` sends SIGKILL, as a crash), starts it again on the same profile and installs the extension again with the same id and UUID. The extension's IndexedDB and `storage.local` stay (`extensions.webextensions.keepStorageOnUninstall`). `beforeInstall(browser)` runs before the install, for example to set Firefox offline again.

BiDi input actions (`page.type`, `page.click`) do not work in extension pages ("privileged scope"). Use `page.evaluate` to fill fields and click.

`chrome.ts` scripts the browser window itself (BiDi `browsingContext.getTree` with `"moz:scope": "chrome"`; it needs the harness's system access):

- `pressShortcut(browser, 'Alt+Shift+N')` presses an extension shortcut as trusted key events. Bring the web page to the front first.
- `extensionShortcuts(browser, extensionId)` lists the modifiers and key of each command Firefox registered.
- `windowState(browser)` returns whether the sidebar is open, its document URL and the URL of the selected tab.
- BiDi cannot script the sidebar document. Drive it from an extension page in another tab with `browser.extension.getViews({ type: 'sidebar' })[0]` (see `quick_note.spec.ts`).

Image acquisition (`acquire_routes.spec.ts`, `offline_save.spec.ts`):

- `fixtures/acquire_server.ts` serves the fixture pages and images of `docs/dev-plan/06` on one port. The Host header picks the site (`page.test`, `img.page.test`, `cdn.test`, `deny.test`, `cors.test`); `ACQUIRE_PREFS` maps the names to 127.0.0.1. Its `log` records every image request with status, cookie and Referer.
- `acquire_helpers.ts`: `addToImageBoard` (real image menu click), `answerPrompt(browser, accept)` (clicks Allow or Deny in Firefox's permission prompt), `settledHud`, `clickHud` and `recordHudPhases` (the HUD in its open shadow root), `setOffline(browser, offline)` (`Services.io.offline`), `serverItems`, `extensionLog` (the diagnostic log, printed when a test fails).

Video save (`video_save.spec.ts`): `fixtures/acquire_server.ts` also serves `cdn.test/vid/clip.mp4` (`fixtures/clip.mp4`, a 2 s 320x180 AV1 MP4) with Range support, and the pages `video`, `overlay` and `overlay2` (a transparent element covers the `<video>`). AV1 because Firefox decodes it in software: the event page has no compositor and gets no frames from a hardware decoder (H.264 and VP9 on macOS fail there with "Expected Planar YCbCr image"), so the poster then comes from the page. The pref `media.contextmenu.video-overlay-detection` decides whether Firefox itself finds a `<video>` under an overlay (the video context) or the extension does (`save-video-over`, which needs page access at `menus.onShown`).

Context menus (`context_menu.ts`, `context_menus.spec.ts`, `save_item.spec.ts`): `clickContextMenuItem` opens every closed submenu above the item (the extension's submenu, then for example "Add to image board"). The image submenu's recent collections are the fixed ids `image-board-recent-0` to `-4`; `menus.onShown` sets them before Firefox draws the menu. A saved HUD card hides after 8 s unless a panel or an editor is open, so do the HUD steps before slow server checks.

Multi-image picker (`multi_image.spec.ts`, `picker_helpers.ts`, `fixtures/gallery_server.ts`): `openPicker` picks "Choose images on this page…" and returns the picker's popup window. Puppeteer shows `about:blank` for extension pages, so the helper finds the new page and reads `location.href`. `pressEnter(harness, picker, selector)` focuses an element and presses Enter as trusted key events in the picker's browser window; Firefox counts it as a user action, so `permissions.request` in a click handler opens its prompt. `answerPickerPrompt` answers that prompt in the picker's window.

Drop to save (`drop_save.spec.ts`, WP-10.61): the sidebar's drops are dispatched by script from the control page into `browser.extension.getViews({ type: 'sidebar' })[0]`. The in-page shelf counts only trusted drag events, so its test starts a native drag with WebDriver BiDi pointer actions (`page.mainFrame().browsingContext.performActions`: pointer down on the image, then moves); Firefox fires trusted `dragstart`, `dragenter` and `dragover` with its real drag data. WebDriver cannot end that drag with a drop here (pointer up, more moves and `releaseActions` leave the drag session open). The shelf's drop target is an extension page in a frame (`shelf/shelf.html`); it is not in `getViews()`, Puppeteer lists it as `about:blank`, and data a content script sets on a DataTransfer cannot be read there. So the test sends the frame its drop with `tabs.sendMessage({ cmd: 'shelfFrameDrop', token, data, files })` (the token from the content-script scope, by `scripting.executeScript`), and reads the frame's line through the content script, which may read the frame's document. A script may not set Firefox's own types (`application/x-moz-file-promise-url`); `setData` throws for them. Run the shelf tests last in a file: the open drag session stays until the page closes.

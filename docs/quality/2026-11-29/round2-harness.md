# Round 2: test infrastructure (journeys, hover flake, real clicks, ports, gesture check)

Round 2 of the first-use fixes (`../2026-11-29-first-use.md`). This area owns the e2e harness: `web/e2e/harness.ts`, the seeds, `cutout_function.ts`, the e2e vitest config, `look-prod-copy.spec.ts`, `make web-local`, a journeys spec and a gesture check. Six agents worked in one tree at once. This one ran its e2e on `E2E_PORT=5206` with `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-harness` (and `r2-harness-c` for the review fixes).

Nothing was committed, pushed or deployed. No migration. The hosted project was not touched, and the prod copy was not reset.

## 1. The ten journeys, as a permanent spec on a real-shaped seed

**Root cause.** The journeys were a scratch spec guarded by `JOURNEYS=1`. They named the prod copy's ids and some of the user's own lines, so they could only run on that copy, and they were deleted after the check. Every committed spec used tiny seeds (audit H2): `seed.ts` has 12 items and no page blocks.

**Change.**

- `web/e2e/seed_journeys.ts`: a seed with the prod copy's counts and shapes and made-up text. Nothing of the user's content is in it.
  - 284 items in the copy's proportions (118 products, 82 pictures, 50 bookmarks, 28 notes, 3 articles, 2 links). 33 have pictures; most have none, as in the copy.
  - 10 collections, 3 nested, in the copy's sizes (46, 21, 6, 0, 22, 19, 13, 7, 5, 3 items). "Flat" is the parent of three subcollections, one of them empty.
  - "Workshop" (inside Flat) is shaped like the user's most used page: a whiteboard of 30 texts (six groups of a header and three lines, and six loose notes); To Do (a title and five to-dos); Notes (about 50 lines in six sections, each an empty line, a heading or short line, then bullets); Shelf ideas (a line and eight bullets on one tied sort key, as the copy's third tab had); then its 21 cards on the Cards tab.
  - Flat's page has rows of 1, 2 and 8 cards. The lone card is a portrait picture with words.
  - Two stacks, one with a cover.
  - 100 page blocks (the copy has 105). It seeds in about 30 s.
- `web/e2e/web_journeys.spec.ts` (`e2e:web_journeys`, in `make test-web-e2e`): the ten journeys and the light 390 px pass. Each journey finds its page, tab, paste point, card, drop target, board group, row and search line by shape (`profile()`), never by name. So the same code runs on the seed and on the prod copy.
  - `JOURNEYS_PROD=1` runs it on the local prod copy. The sign-in is read from `.prod-copy/account.txt` at run time, and the owner id comes from the session's token.
  - `JOURNEY_SHOTS=<folder>` saves a screenshot per step, as a supplement.
  - Every journey uses real input: `realPaste` (the system clipboard, then ⌘V), `pointerDrag` (one move a frame), `press`/`hover` (a stepped pointer path), double clicks, right clicks, Shift-clicks and keys typed at full speed. The card drag in journey 3 is a pointer drag onto the sidebar's pointer drop target. Native HTML5 drops are not in the journeys (headless Firefox can't finish one).
  - Each journey puts back what it changed: the pasted lines (⌘Z), the card (Undo), the frozen board, the tab's name, the board's edits (⌘Z until the elements match, and the height back), the notebook (block menu, Delete), the report note (to Trash). (Corrected after the second review: that left the items the steps made, 2 notes and 8 in Trash, and a collection. Each journey now also deletes those for good, and a last test checks the library holds what it held before; see "Review fixes (second review)", 1.)
- `web/e2e/harness.ts` gets the kit the audit asked for: `realPaste`, `pointerDrag`, `chord`, `CLIPBOARD_PREFS`, `nextFrame`, `synced`, `aimAt`, `hover`, `press`, `moveTo` and `MOD`.

**Tests.** `e2e:web_journeys`: 12 tests: journeys 1 to 10, 6b (lines that share a sort key, moved into a notebook and back with ⌘Z, keep their order) and the light pass at 390 px.

**Verified.**

- Seed mode, three runs in a row on one build after the review fixes: 12 of 12 each (112 s, 108 s, 107 s). I looked at the screenshots of the third run (`JOURNEY_SHOTS`): the tied lines back in order after ⌘Z with "Undone: …" toasts, and the card menu over the page and its toast.
- 6b found a product bug in the notes area: ⌘Z of "Move into notebook" brought lines that share a sort key back in reverse order (undo revived the moved blocks last-first, each under a new, increasing id, and tied keys show in id order). It went to the notes agent, whose fix in `web/src/core/page/editor.ts` makes 6b pass.
- Prod mode (`JOURNEYS_PROD=1`) on the local prod copy as it stands: 9 passed, 6b skipped (it never runs on the copy), and journeys 1 and 6 stop at their preconditions before they change anything. The copy is no longer as `make prod-copy` made it: its Notes tab has no lines left, only an empty notebook made on 11-29 at 18:54 UTC, hours after the copy, so by a run on the copy during this round. The tab with the most lines is now the tied one, which has no empty line between sections (journey 1) and whose lines journey 6 refuses to move ("run make prod-copy first"). I was not to reset the copy; the integration round runs `make prod-copy` before its prod runs.

**How it slipped through.** The real-shaped check was done once, on the copy, by hand-run code. Nothing kept it. Specs that need a shape built a small one of their own (`web_page_cards_tab`: 3 cards and two lines).

## 2. `web_living_cards`: the hover lift that never came

**Root cause.** A probe repeated the first test in fresh browsers and recorded, every frame, the lamp card's box, its cell's transform and `:hover`. It failed 7 times in 42.

- After sign-in, the first sync was still running. Rows arrived after the item rows (an item's assets give its height), the masonry grid re-placed its cards, and each cell slid to its new place over 360 ms (`.masonry-cell { transition: transform }`).
- `findCard` returned as soon as the card existed, mid-slide. `page.hover` then jumped the pointer to the card's centre at that moment. The cell slid on, out from under the still pointer. Firefox moved `:hover` off the card (the log shows `hov: true` for 30 to 50 ms, then `false`), and the lift never came.
- It was the grid's designed motion meeting a pointer that doesn't move. It was not a bug in the app: a person moves the mouse again.

**Change.**

- The spec waits for the first sync to end (`synced(page)`, the sidebar says Synced) after each sign-in.
- Its hover goes through the harness's `hover()`. `aimAt` waits until the element is still: the same box for three frames and no finite animation running on it or an ancestor. Then the pointer travels there in steps.
- Its Display panel tile and the hover-bar buttons are pressed with a real pointer (`press`).

**Tests.** `e2e:web_harness` › "hover() waits for a card that is still sliding to its new place". It narrows the window, so every card slides, and hovers at once. Against the base helpers it failed every time; it passes with the new ones. `e2e:web_living_cards`: 6 tests.

**Verified.** The probe on the new path: 30 of 30 fresh browsers. `web_living_cards` alone: 3 runs in a row, 6 of 6 each. It passed again in the full run after the review fixes.

**How it slipped through.** The spec's own comment named the cause ("the cards move to their new layout: wait for the card where it lands") but waited only for the card to exist, not for it to stop.

## 3. Real clicks: a stepped pointer path, and the Radix submenu

**Root cause.**

- The harness's `click()` called `el.click()` in the page (82 calls). No pointer moved: a covered button was clicked through its cover, and nothing on the way happened (audit H3).
- Puppeteer's `page.click` and `mouse.click` jump: one pointer move straight to the target. A Radix submenu keeps itself open only while the pointer heads from the sub-trigger towards it (its pointer grace area needs the moves in between). A jump from the sub-trigger onto an item closes the submenu before the item takes the click. A probe on the card menu's "Add to collection" submenu: the jump lost the click 2 times in 2, the stepped path took it 2 times in 2. (The second review found a case where the jump takes it; the jump loses it in some places, not all. See "Review fixes (second review)", 6.)
- Puppeteer's BiDi `mouse.click` doesn't record where it left the pointer (`#lastMovePoint`), so the next stepped move starts from a stale point.

**Change.**

- New `press(page, aim, { button, count })` and `hover(page, aim)`. `press` finds the element, waits until it is still (`aimAt`), checks the point with `elementFromPoint` (a covered element fails by name: "covered by div.e2e-cover"), moves the pointer there in steps from where it is, and presses. (Corrected after the second review: `moveTo` did not update Puppeteer's point after a click, so a path started where the pointer had been before the click. It does now; see "Review fixes (second review)", 5.)
- `click()` is `press()` on the element with that text or label (since the review; see "Review fixes").
- `openCard` is one real click on the card, beside its hover bar (`avoid`: the bar shows under the pointer and covers a short card's centre). `accountMenu` is a real click (it dispatched a `pointerdown`).
- The journeys use them for every menu, the submenu "Move into notebook" › "New notebook" included.

**Tests.** `e2e:web_harness`, 8 tests:

- `press()` moves a real pointer in steps, then presses (trusted pointerdown, pointerup, click; at least 5 moves);
- `press()` fails by name on a covered button;
- `click()` is a real press: the same, and the field that had the focus loses it;
- `click()` fails by name on a covered button;
- a Radix submenu item takes `press()` after its sub-trigger;
- `hover()` waits for a sliding card;
- `openCard()` opens the overlay with one trusted click on the card;
- `openCard()` clicks a short card beside its hover bar.

Against a copy of the base helpers, 4 of the first 5 failed. The submenu test passed there too, because `el.click()` moves no pointer at all. The two `click()` tests failed on the tree before the review fix (`['click:false']`, and the covered button was clicked through).

**Verified.** With `click()` a real press, one full e2e run on one build (51 files, all but the journeys and the opt-in look spec; 1130 s): 50 files and 257 of 258 tests passed. The one failure, `web_read_later` › "the context menu marks one read, and Undo brings it back" (1 run in 5 alone), was a product bug the fake click had hidden; see "Review fixes". After its fix: `web_read_later` 6 of 6 runs, and the 8 specs whose helpers or layers changed (`web_effects`, `web_page_effects`, `web_stacks`, `web_stack_out`, `web_auctions`, `web_board_tools`, `web_page_notebook`, `web_organize`) 51 of 51 tests.

**How it slipped through.** `el.click()` always "works". The one real pointer path the specs needed (a submenu) came only with the journeys, which used their own `realClick`.

## 4. Ports: the cutout function and `make web-local`

**Root cause.**

- `cutout_function.ts` listened on `127.0.0.1:5176` for every run (`CUTOUT_FUNCTION_PORT = 5176`). Two runs side by side collided there, which is why only one agent could run `web_cutouts` at a time.
- `make web-local` served on 5175, the default e2e port. It also built into `web/dist`, the default e2e run's folder, so an e2e run beside it either failed to start or rebuilt what it served.
- A build bakes the functions URL into its code and its CSP. With `SKIP_BUILD=1` over a build made for another port, every cutout call would be refused, with no message.

**Change.**

- `web/e2e/ports.ts`: every port of a run derives from `E2E_PORT` (default 5175). The cutout function is on `E2E_PORT + 1000` (`E2E_FUNCTIONS_PORT` overrides it). `make web-local` is on `WEB_LOCAL_PORT`, 5185 (5180 was the first choice, but another project's dev server holds 5180 on this machine). It checks they are ports, and `vitest:e2e_ports` checks the Makefile's default is the same.
- `cutout_function.ts` takes its port and default CORS origin from it: `startCutoutFunction(falUrl, origin = ORIGIN)`.
- `harness.ts` refuses a build whose CSP doesn't name this run's functions origin (`wrongBuild`), by name.
- `make web-local` builds into `.prod-copy/web` (git-ignored) and serves it on 5185 with that build's own `_headers` (`node e2e/built.ts`; Vite's preview reads `web/dist/_headers` whatever folder it serves). `look-prod-copy.spec.ts` shoots `http://localhost:5185` (`LOOK_ORIGIN` overrides it). The WP-10.74 row in `progress.md` notes the change.

**Tests.** `vitest:e2e_ports`: 5 tests (two E2E_PORTs give two function ports, neither on the other's library port; the override; web-local apart from both and the same as the Makefile's; a bad port refused; a reused build named). The first two failed before the change: both runs got `http://127.0.0.1:5176/functions/v1`.

**Verified.** `web_cutouts` ran in that full run with its function on 6206 (the build's CSP names `http://127.0.0.1:6206`), while other agents ran e2e beside it, and passed.

**How it slipped through.** Round 1 fixed the CORS half (the function learned the run's origin) and not the port, because one agent ran `web_cutouts` at a time.

## 5. A check that e2e specs perform gestures

**Change.**

- `web/eslint-rules/real-gestures.js` (`saver/real-gestures`, on `web/e2e/**/*.ts` in `eslint.config.js`). It flags `new ClipboardEvent`, `new DragEvent`, any event of type `paste` or `drop`, and any input event built to dispatch: `MouseEvent`, `PointerEvent`, `KeyboardEvent`, `InputEvent`, `FocusEvent`, `TouchEvent`, `WheelEvent`, `CompositionEvent`, and `Event`/`CustomEvent` with an input type such as `focus` or `click`. Since the review it also flags `click()`, `focus()` and `blur()` called on an element in the page (inside a function passed to `page.evaluate`, `$eval`, `$$eval`, `evaluateHandle` or `waitForFunction`): `el.click()` is an untrusted click with no pointerdown, no pointer path and no focus change, the very fake the harness's `click()` was. App events (`saver:tag-selection`, `resize`), Puppeteer's own presses and real input pass.
- `web/e2e/synthetic-gestures.json` is the allow-list. Each entry has a file, a kind, a count and why. An entry that counts fewer than the file has fails, and so does one that counts more ("lower the entry"), so the list only shrinks.
  - **Blind spots (5 entries, 14 sites).** Native HTML5 drops in `web_capture` (3), `web_video` (1), `web_nested_sidebar` (5), `web_folders` (3) and `web_stacks` (2). Headless Firefox never fires `drop`, and a drop from Finder can't be made by WebDriver at all.
  - **Debt, built events (13 entries, 20 sites in 11 specs).** A real gesture would do; each entry says which:
    - window focus in 2 specs: a probe showed that `page.bringToFront()` on another tab and back fires real `blur`, `visibilitychange` and `focus` headless;
    - double clicks, right clicks, ⌘-clicks and Radix `pointerdown`s in 9 specs;
    - one `+` keydown.
  - **Debt, element gestures in the page (19 entries, 35 sites in 16 specs):** 27 `el.click()`, 4 `el.focus()`, 4 `el.blur()`. Each entry names what it presses and the `press()` that would replace it.
  - The three hand-built pastes (`web_capture`, `web_notebook`, `web_report`) are not on the list. The other agents changed them to a real ⌘V during this round. No hand-built paste is left in `web/e2e`.
- Scratch files are left out by pattern, not by name: `web/.gitignore` ignores `e2e/zz_*`, `eslint.config.js` ignores what that file ignores, and the unit test judges the files `git ls-files -co --exclude-standard` lists (tracked, or new and not ignored). No entry names a scratch file.
- `web/src/e2e_gestures.test.ts` (`vitest:e2e_gestures`, in `make test-web`): the rule's cases, and the rule run over each kept file in `web/e2e` against the list, one test a file.

**Tests.** `vitest:e2e_gestures`: 7 rule and list tests, and one test for each of the 62 kept files (69 in all). With an empty list it named 41 built-event sites in 20 files before the review; the three pastes were among them earlier in the round. With the element gestures added, the rule found 46 more sites in 20 files. Nine are now real gestures (the toast Undo presses in `web_read_later` and `web_stacks`, the fake helpers in `web_effects` and `web_page_effects`, and this area's own `web_harness` and `web_journeys`), two went in another agent's edit of `web_polish` during the round, and 35 in 16 files are listed as debt. All 69 tests pass, and `eslint e2e/` is clean.

**How it slipped through.** Nothing checked it. The audit's process change 1 asked for this check; round 1 only wrote it down.

## Also changed

- **One build per run.** `web/e2e/global_setup.ts`. Vitest gives each spec file its own modules, so `harness.ts`'s `built` flag was false in every file and the library was rebuilt for each of about 60 files. While other agents edited the tree, later files tested other code than earlier ones. The build now happens once, in vitest's global setup, and `SKIP_BUILD=1` reaches the files. `LOOK=1` and `SEED=1` build nothing. A probe confirmed that env set in a global setup reaches the test workers.

## Pattern sweep

| Kind of mistake | Sites found | Fixed here | Listed (others' files) |
|---|---|---|---|
| Acting on an element before it is still (mid-slide after a sync or a re-layout) | every pointer gesture that reads a box once and acts: 88 `page.click`, 12 `page.hover` and 57 `mouse.click` in 19, 10 and 17 specs | `web_living_cards`; every harness `click()` (94 in 31 specs), `press()` (72 in 19), `hover()` (20 in 7) and `openCard()` (17 in 11) now waits through `aimAt` | the `page.click`/`page.hover`/`mouse.click` sites: they pass today; each is a candidate for `press()` when it flakes |
| A pointer that jumps (`page.click`, `mouse.click`, `page.hover` with no path) | the same 88 + 12 + 57 sites | `harness.ts` (`click`, `press`, `hover`, `openCard`, `accountMenu`), `web_living_cards`, `web_journeys`, `web_harness` | the same sites in other areas' specs; a Radix submenu item is the case that fails, and every submenu in the journeys and `web_harness` goes through `press()` |
| A synthetic gesture (`dispatchEvent`, in-page `el.click()`/`focus()`/`blur()`, a helper named like a gesture that fakes it) | 41 `new …Event` sites in 20 files; 46 in-page element gestures in 20 files; 3 fake helpers (harness `click()`, `web_effects`' `press()`, `web_page_effects`' `clickEnabled()`) | harness `click`, `openCard`, `accountMenu`; the two local helpers; the toast Undo presses in `web_read_later` and `web_stacks`; `web_journeys`' four `blur()`s; `web_harness`' `focus()`; `web_living_cards`' layout tile | `synthetic-gestures.json`: 32 debt entries (55 sites), each with the real gesture that would replace it; the rule fails on any new one |
| A resource shared by runs side by side | the cutout port 5176; `make web-local`'s 5175 and `web/dist`; a reused build's CSP; a rebuild per spec file | all four | `vite.config.ts` `builtHeaders()` reads `./dist/_headers` whatever `--outDir` is (harness and web-local pass their own); `supabase/functions/link-preview/handler.ts` allows only `localhost:5175` of the local origins (e2e stubs it, so no run fails); `docs/dev-plan/07-web-library-design.md:281` and `web/src/sw/register.ts:2` still call 5176 the dev server's port (it is 5174) |
| A check that lives only in a scratch spec or on a tiny seed | the journeys; 48 of the specs on `seed.ts` (12 items, no page blocks) | the journeys | other specs keep their own small seeds; `seed_journeys.ts` is there for any that need the shape |

## Open

- `e2e:web_folders` › "a gap shows a folder's reach, which wakes no folder" fails about 1 run in 3 alone, with the real `click()` (2 of 5) and with the old `el.click()` (1 of 6), always at 740,497 on the seed at 1440 wide. A probe: before the pointer moves there, the browser's hit test already gives the lone last-row folder's link (its box runs from y 470 under row 2). `gapPoints('reach')` picks the point because row 2's reach is painted on top there, but the reach takes no pointer, so the pointer wakes the folder hidden under it. Whether it shows depends on which folder is in front. A product question for the layout area (`FolderStack.tsx`, `folders.css`), or a test that should drop gap points over another folder's box; passed to the main session.
- Prod mode needs a fresh `make prod-copy` before it can pass journeys 1 and 6: the copy's Notes tab lost its lines during this round (above). The integration round refreshes the copy.
- Since the second review, 12 `page.focus()` and `page.type(selector)` calls in 8 other specs are on the allow-list as debt too (11 entries), each with its real gesture.
- After ⌘Z of "Move into notebook", the Trash holds the pages the move made (second review, 1). The journeys delete them for good; whether undo should leave them is a product question for the notes area.
- `web_short_rows` (mid-drag height) and `web_themes` (reduced-motion frame) each failed once in the second review's full run and passed twice alone; passed to the main session.
- 35 in-page element gestures (`el.click()`, `focus()`, `blur()`) and 20 built input events in other areas' specs are on the allow-list as debt, each with the real gesture that would replace it. The rule keeps the list from growing.
- 88 `page.click`, 12 `page.hover` and 57 `mouse.click` calls in other specs move the pointer in one jump from a box read once. They pass today; a Radix submenu item is the known case that fails, and every submenu in the journeys goes through `press()`.

## Review fixes

The review found two things in this area. Both are fixed; the first one brought up a product bug.

### 1. `click()` still clicked with `el.click()` unless `E2E_REAL_CLICK=1`

**Root cause.** The first fix made `click()` a real press, and a full run failed 8 files. The default then went back to `el.click()` behind `E2E_REAL_CLICK=1`, in the same edit that fixed the harness's own cause (`openCard` landing on a card's hover bar), and the other failures were not read again with the real press. So `click()` sent no pointerdown and moved no focus, and a spec that "pressed" a toast's Undo passed without the product fix it was for: the round 1 theme of fake gestures, in the helper every spec uses.

**Change.**

- `click()` is `press()` on the element with that text or label; `E2E_REAL_CLICK` is gone. No spec needed `el.click()`, so there is no `clickProgrammatically`.
- Two local helpers that faked a press the same way now press for real: `web_effects`' `press()` and `web_page_effects`' `clickEnabled()`.
- Two toast Undo presses that used `el.click()` in the page are real presses: `web_read_later` (the newest toast's) and `web_stacks`.
- `web_journeys` clicked the page and then called `blur()` in the page before ⌘Z, four times. Now `clickOutsideText()` clicks the empty header band and checks the focus left the text. A probe showed where it goes: the main pane (`tabindex=-1`, the skip link's target).
- `web_harness`' new focus test puts the focus in its field with a real press, not `focus()`.
- The gesture rule (`saver/real-gestures`) also flags `click()`, `focus()` and `blur()` called on an element in the page. The 35 sites left in 16 other specs are on the allow-list as debt, each with the press that would replace it.
- Comments in `web_page_drag`, `web_rail_drop` and `web_stack_out` that said `click()` is `el.click()` are corrected.

**What the real press found.** In the full run, `web_read_later` › "the context menu marks one read, and Undo brings it back" failed (1 run in 5 alone). A probe recorded the events: the pointerdown landed on a toast ("Marked as read · Undo", from the test before), not on "Mark as read". The toast stack (`z-[70]`, fixed) sat over the open menu (`z-50`). A person who marks one card read and then picks the next card's "Mark as read" where the last toast still shows hits the toast, and the menu closes. `el.click()` clicked through it.

- **Root cause.** The layer order: toasts were above everything a person opens. Toasts must stay above dialogs and sheets (an Undo toast over an open item), but not above a menu the person just opened.
- **Change.** Toasts `z-[55]`. Menus (`kit/menu.tsx`), submenus (`ItemContextMenu`, `LinkMenu`, `MoveToRow`, `LotMenu`), popovers (`kit/popover.tsx`) and the board's item picker `z-[60]`, with the tooltip, the slash menu, the format toolbar and the sidebar's suggestions, which were already at 60 and also under the toasts. Dialogs, sheets and the phone drawer stay at 50. The order is written at the toast stack (`toasts.tsx`).
- **Test.** `e2e:web_harness` › "a menu opens above the toasts: its item under a toast takes the press". At 390 × 560 a card's menu, opened just above a toast, is pushed up into the toast's band; the browser's own hit test at the item's centre must find the item. It failed before the change ("covered by span.min-w-0", the toast's text) and passes after.
- **Verified.** `web_harness` 9 of 9; `web_read_later` 6 of 6 runs; the 8 specs that use the moved layers or changed helpers, 51 of 51 tests. A second full e2e run after every review fix, on a fresh build (992 s): 50 of 51 files, 258 of 259 tests; the web unit suite 3301 of 3301; `tsc` clean. The one failure is `web_folders`' gap test, which fails with the old `el.click()` too (below, Open).

### 2. Scratch files in the gesture check

Checked: no entry names a `zz_*` file. Scratch files are left out by pattern: `web/.gitignore` ignores `e2e/zz_*`, `eslint.config.js` ignores what that file ignores, and the unit test judges what `git ls-files -co --exclude-standard` lists. Its test "judges every e2e file the repo keeps, and no scratch file" fails if any other file is left out. This area's nine scratch probes are deleted.

**How it slipped through.** The opt-in looked like a step towards the real press, and the report described the real one. Nothing checked that the helper every spec calls was itself a real gesture; `e2e:web_harness` tested `press()`, not `click()`. It now tests both, and the rule flags `el.click()` in any spec.

## Review fixes (second review)

A second independent review re-ran the claims above and found ten things, five of them medium. I checked each one myself. All ten were real; the sixth was half right (see 6). Each fix has a test that failed before it, or a probe that shows the old state, and the test passes after. Run with `E2E_PORT=5206`, `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-harness-c`.

### 1. The journeys left the library changed, and nothing checked it

**Checked.** True. "Each journey puts back what it changed … This is what makes the prod mode safe" (section 1) was false. The journeys put back the page, not the items their steps made:

- ⌘Z of "Move into notebook" sends the notebook's pages to Trash (6 on the seed, 1 in 6b).
- A notebook's block menu Delete returns its pages to the page as notes (journey 6's Garage and Tools; `page_notebook.test.ts` makes this the design).
- A report saves a note and, the first time, makes the Saver feedback collection (journey 9). The journey sent the note to Trash and left both there.

**Root cause.** Each journey's `finally` undid what it saw on screen, and no test compared the library after the journeys with the library before them.

**Change** (`web/e2e/web_journeys.spec.ts`).

- `library()` reads what the library holds: its live items, its Trash, its live collections, each live item's memberships and places, and every live page block but a board's elements, by what the block shows rather than its id (an undo may bring a block back under a new id). `beforeAll` keeps it as `start`.
- A last test, "the library holds what it held before the journeys", polls until the library is `start` again and fails with the difference.
- `putAway(ids)` puts away items a journey made, as a person does: a live one to Trash from its card's menu in Everything, then each one deleted for good from its card's menu in Trash ("Delete now"). It checks that the confirm names one item, so nothing else in the Trash goes. Journeys 6, 6b and 9 call it from their `finally`. Journey 6 calls it only once the Notes lines are back on the server, because until then the pages hold them. 6b calls it only once its lines are back.
- `putAwayNew(known, made)` first waits until the server has the `made` items the journey saw made. Without that wait the last test failed on its second run: 6b's page was still in the browser's outbox when the server was read, so it stayed in Trash.
- Journey 9 deletes the Saver feedback collection from its sidebar row's menu when the run made it (never on the prod copy, where it already exists).
- The last test also found that journey 4 left a block behind. Renaming the derived Cards tab writes its block. Renaming it back kept that block, named Cards. Journey 4 now puts the name back with ⌘Z: the first rename writes the block in the same undo step (`core/page/tabs.ts`), so the undo takes the block away too. A rename back is the fallback.
- `findItem(page, id)` in `harness.ts` scrolls the virtualized grid to a card by its id (`findCard` shares its loop).

**Tests.** `e2e:web_journeys` "the library holds what it held before the journeys" (13 tests in all). Its first run on the new code failed with the leftovers named: `tab:Cards` and one item in Trash. Its second run failed with `note "Shelf ideas"` in Trash (the outbox race above). It passes after each fix.

**Verified.** Seed mode, three runs in a row on one fresh build: 13 of 13 each (151 s, 137 s, 135 s), the last test included. In the third run's screenshot at journey 10 the sidebar shows Everything 284, Quick notes 28, Trash 0 and no Saver feedback. After its run the review saw 286, 30, 8 and the collection.. Not run in prod mode: the copy is still the one that lost its Notes lines earlier in this round (Open), and the integration round runs `make prod-copy` before its prod runs.

**Seen, not changed (notes area).** After ⌘Z of "Move into notebook" the Trash holds one note for each page the move made. A person who undoes the move finds notes in Trash that they never made themselves. The journeys now delete them for good; whether undo should leave them there is a product question for the notes area.

### 2. Journey 3 never checked that Undo worked

**Checked.** True. `poll()` returns its last value at its deadline, and the check was only `toContain(p.page)`. That passed whether Undo had taken the card out or not. The `finally` also fell back to ⌘Z without saying so.

**Change.** The journey presses the Undo of the toast that says "Added 1 item to …" (it finds that toast's place in the stack, so another toast's Undo is never pressed). It records which way the card was put back. It checks the toast's Undo ran and that the card is out of the target collection and still in the page's own.

**Sweep.** Every other `poll()` in `web_journeys` and `web_harness` is followed by a check of the condition it waited for. Journey 9's `trashFromCard` did not check its poll; it now checks that the note is in Trash.

### 3. The Display panel sat under the toasts

**Checked.** True. The panel is a Radix popover with its own CSS (`.display-panel { z-index: 50 }`, `web/src/styles/layout.css`), not `kit/popover.tsx`. So the sweep's z-60 change missed it, and an Undo toast (55) covered its lower tiles. A probe at 1280 × 900 opened the panel while the Undo toast was up, then hit-tested where the two overlap: at z 50 the toast took the point (`{"z":"50","hit":"toast"}`), at 60 the panel did (`{"z":"60","hit":"panel"}`).

**Change.** `.display-panel` is at z-index 60, with the menus. The layer order at the toast stack (`toasts.tsx`) names it.

**Test.** `e2e:web_harness` › "the Display panel opens above the toasts: where they overlap, the panel takes the press". It adds a card to Home from its menu (the Undo toast comes up), presses Escape (the right click selected the card, and the Display pill steps aside while the selection bar is up), presses Layout, and hit-tests the overlap. Its first run failed before it reached the overlap, because the pill was hidden behind the selection bar. With the Escape and the fix it passes. The z-50 probe above stands in for the run that would fail without the fix (the CSS can't be reverted while other agents test this tree).

**Sweep.** Every CSS z-index of 40 or more, and every Tailwind `z-40`/`z-50`/`z-[5x]` in `web/src/ui`, checked. The ones left under the toasts are sheets, dialogs, scrims, the page inspector and the phone title-style sheet, which stay under them by design. Every other opened layer (the slash menu, the format toolbar, the sidebar suggestions, the flyout, the menus, popovers and pickers) is at 60 or more. Not covered: menus Excalidraw draws inside the board's own stacking context.

### 4. The gesture rule did not see page.focus() or page.type(selector)

**Checked.** True. Puppeteer's `page.focus(selector)`, `page.type(selector, text)` and an ElementHandle's `focus()`, `type()` and `press()` run `el.focus()` in the page first. The rule saw only `el.focus()` written inside a function passed to `page.evaluate`.

**Change.**

- `saver/real-gestures` (`web/eslint-rules/real-gestures.js`) flags a `focus()`, `type()` or `press()` call made from the test, unless it is on Puppeteer's keyboard (`page.keyboard.type`/`press`, real input). The kinds are `page.focus()`, `page.type()` and `handle.press()`. The harness's `press(page, …)` is a plain call and passes. In the page, `el.focus({ preventScroll })` with its options is flagged too.
- `harness.ts` `signIn` typed with `page.type(selector, …)`. It now presses each field and types with the keyboard.
- The other 12 sites in 8 specs (`web_page_cards_tab`, `web_report`, `web_capture`, `web_collection_icons`, `web_library`, `web_organize`, `web_signup_gate`, `web_stacks`) are other areas' files. They are on the allow-list as debt, 11 entries, each with the real gesture that would replace it. The list has 48 entries now.

**Tests.** `vitest:e2e_gestures` 71 tests: two new rule tests (the calls flagged, the real keyboard and the harness's `press()` left alone). The new rule failed the per-file tests of 9 files (14 sites) until the harness was fixed and the rest were listed.

**Not flagged.** `page.select()` dispatches synthetic `input` and `change` events, but its name clashes with `stack.select()`, and no spec uses it. In-page `el.select()` (text selection, one site in `web_title_style`) is not a pointer or focus gesture.

### 5. press() and hover() started their path from a stale point

**Checked.** True. `moveTo` was `page.mouse.move(x, y, { steps })`. Puppeteer's BiDi `move()` starts its steps from the last `move()` (`#lastMovePoint`), and its first step is that point itself. `mouse.click()`, and so `page.click()` and `ElementHandle.click()`, never set it. So after any such click, the next press first jumped the pointer back to where it had been, firing `pointerover` and `pointerenter` there. Section 3's "moveTo, which updates Puppeteer's point" was wrong.

**Change.** `harness.ts` records where each Puppeteer mouse left the pointer: `trackPointer` wraps the mouse class's `move`, `click` and `reset` once. `open()` turns it on for every page, and `moveTo` does too. After a click, `moveTo` first moves onto the pointer's own place, so the stepped path starts there.

**Test.** `e2e:web_harness` › "press() after a page.click elsewhere starts its path where the pointer is". Before the fix it failed with the recorded path `[[40,40],[72,98],…,[360,620]]`: the first move back at (40, 40). After the fix every step lies between the click and the target.

### 6. The submenu test did not guard the stepped path

**Checked.** Half right. On the test's own case (the chair's card, "Lisbon trip"), a jump from the sub-trigger onto the item took the click, so the test passed with a jumping pointer too. But the premise holds elsewhere. A probe tried 9 mixes of card, collection and approach a run, in 3 runs, then the one case below alone in a 4th. That case lost the click every time: the note's card at the grid's right edge, its menu opened leftwards and the submenu rightwards, "Home" the submenu's first item, level with the sub-trigger. After the jump both menus closed, with no toast and no membership. `press()` on the same item took it.

**Change.** The test now uses that case and does both: the jump first, which must lose the click (if it ever takes it, the test says the case no longer guards the path), then `press()`, which must take it.

### 7. The toast-over-menu test accepted a partly covered item

**Checked.** True. `aimAt` with no `at` tries the centre and then four more points, and returns the first one that hits. That is right for a press, where a person aims at what they can see. It is wrong for this test, whose comment says it checks the centre. The test now passes `at: { x: 0.5, y: 0.5 }`, so only the centre counts.

### 8. synced() took "Not synced yet" as synced

**Checked.** True. `/Synced/i` anywhere in the first `nav` also matched "Not synced yet", "Sync failed: last synced …" and "Offline: last synced …". **Change.** The sync line must start with "Synced" (`sync.last`). The line is read from the sidebar's `aria-live` text, or, in the narrow sidebar, from its sync button's label. **Test.** `e2e:web_harness` › "synced() waits for "Synced …" and not for a line that only mentions it": in a blank tab it sets each line in a `nav`. Before the fix "Not synced yet" resolved; after it only "Synced now" and "Synced 2 min ago" do.

### 9. Journey 10 pressed the first ⌘K page hit

**Checked.** True. It waited for some hit to hold the line, then pressed the first hit. `profile()` now keeps the searched line's block id. The journey waits for that block's hit (`[data-page-hit="<id>"]`), presses it, and checks that the same block is on screen with the line's text.

### 10. probeButton counted each move several times

**Checked.** True. Each call added another document `pointermove` listener, so by the third test one move counted three times and "at least 5 moves" passed with 2. The listener is now added once a page and reads the current probe.

### Runs

- `e2e:web_harness` 12 tests (four new or rewritten: the stale start, `synced()`, the Display panel, the submenu jump): 12 of 12 in each of three runs, one of them with `web_living_cards` (6 of 6) and `web_read_later` (6 of 6).
- `e2e:web_journeys` 13 tests: three runs in a row, 13 of 13 each (above).
- `vitest:e2e_gestures` 71 and `vitest:e2e_ports` 5: 76 of 76. `npx eslint e2e/ eslint-rules/` clean; `tsc --noEmit` clean; `prettier --check` clean on every code file changed here.
- A full e2e run on a fresh build (52 files with the journeys; 1426 s, on a machine other agents loaded): 50 files and 273 of 275 tests passed. The two failures are in other areas' specs, and each passed twice alone right after:
  - `web_short_rows` › "reorders the masonry row without resizing it mid-drag" (the row's height moved 5.5 px). The layout area's new spec, which that area is still changing. It uses only the harness's `signIn` and its own `page.mouse` moves.
  - `web_themes` › "with reduced motion the live backdrop is one still frame". The second look at the canvas gave a nearly empty image (3,670 characters against 598,438), as if the canvas had been resized and cleared between the two looks. The test does not wait for the first sync.
- Both failures went to the main session. `web_folders`' gap test (Open) passed in this run.
- Scratch probes (`zz_harness_c_submenu`, `zz_harness_c_zprobe`) deleted; no `zz_*` file is left in `web/e2e`.

**How these slipped through.** Each check looked at the step it made and not at what was left after it: the cleanup at the page and not the library, the Undo at a list that still held the page, the hit test at whichever point hit. The z-order sweep searched Tailwind classes and the kit, and the Display panel's layer is in a CSS file. The rule looked for the fake by its spelling in the page, and Puppeteer makes the same fake under its own names.

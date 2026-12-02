# Report a problem: quick bug notes from Saver (2026-11-29)

The user asked: "Add quick bug note from saver, makes it easier than typing and pasting to claude".

## What was built

- **Report a problem** in the web library. You can open it in two ways:
  - Press ⌥⇧B (Alt+Shift+B) from anywhere, including a text field, the notebook or an open item. Nothing else in the app uses this shortcut: not the browser, Tiptap or Excalidraw (Excalidraw uses Alt+Shift+D and C). It matches the extension's own Alt+Shift+N and Alt+Shift+S commands.
  - Choose "Report a problem" in the account menu, which shows the shortcut hint.
  - The ⌘K search lists no commands (it suggests chips only), so the entry was not added there.
- **The sheet** opens with the focus in one multi-line text box.
  - Pasting or dropping an image attaches it, and each attached image has a remove button.
  - ⌘↵ (Ctrl↵) or Save saves the report. Escape closes the sheet and keeps a local draft, which comes back on reopen and after a reload.
  - After the local commit, a toast says "Saved to Saver feedback".
  - A one-line hint says what is added, for example "Adds this page, 2 selected items, the browser and the build".
- **The saved note** is an ordinary note, created through `organize.createCollection`, `saveNoteDraft` and `updateTags` in one local transaction, so it works offline and syncs like any other note.
  - It is filed in "Saver feedback". That collection is created on first use and found again later in any letter case.
  - It is tagged `bug`.
  - The body is the user's text, then the images as `note_image` assets (`![Photo](saver-asset:<id>)`), then `## Context`.
  - Context lists the page title, route, collection (name and id), open item, selected ids, search, window size and DPR, theme, online state, build, user agent, time and time zone.
  - Context also includes the console section, described next.
- **Console ring buffer**: installed at startup (`main.tsx`). It keeps the last 20 `console.error` and `console.warn` calls, uncaught errors and unhandled rejections, in memory only. Tokens are redacted.
- **Build id**: version `__APP_VERSION__`, the hashed entry bundle (`index-<hash>.js`) and the Vite mode.
- **`make bugs`** (`tools/bugs.mjs`): prints the open reports from the local stack as Markdown, read only.
  - It reads notes tagged `bug` without `fixed`, for `prod-copy@test.local`, or another user with `--user`.
  - Images are copied to `.prod-copy/bugs/<id>.<ext>`, so an agent can open them.
- **Agent brief**: `docs/agent-brief.md` has a new "Bug rounds" paragraph that tells agents to start a round with `make prod-copy && make bugs`.

## Files

- New:
  - `web/src/lib/console_ring.ts`
  - `web/src/data/report.ts`
  - `web/src/ui/report/ReportProblem.tsx`
  - `tools/bugs.mjs`
- Edited (small additions only):
  - `web/src/main.tsx`
  - `web/src/ui/library/LibraryScreen.tsx` (mounts the host)
  - `web/src/ui/library/SyncStatus.tsx` (menu item)
  - `web/src/messages/en.json` (`report.*`)
  - `Makefile` (`bugs`)
  - `docs/agent-brief.md`

## Tests

| Suite | Test | Count |
| --- | --- | --- |
| vitest | `vitest:console_ring` | 6 |
| vitest | `vitest:report` | 8 |
| vitest | `vitest:report_problem` | 6 |
| pytest | `pytest:tools/tests/test_bugs.py` | 4 |
| e2e | `e2e:web_report` (Firefox, production build, local stack) | 2 |

The e2e test opens the sheet with Alt+Shift+B over an open item and pastes a screenshot. It saves with Ctrl+Enter and then checks four things on the server: the note, the "Saver feedback" collection, the tag `bug`, and the `note_image` upload with its Context lines. It then opens the sheet from the account menu and closes it with Escape.

## Verification

- `pnpm --filter @saver/web exec vitest run`: 2679 of 2679 passed with this change in place. A later run had 12 failures, all in other agents' unfinished page and board work (`page.board.*` and `page.notebook.*` keys, the native titles in `BoardBlock` and `NotebookBlock`, and timing in the cutout tests). None of those failures are in report files.
- `tsc --noEmit`: clean except `e2e/zz_audit_capture.spec.ts`, which belongs to another agent.
- `eslint` and `prettier` pass on every file this change touched.
- `uv --directory tools run --locked pytest tests`: 27 passed.
- `python3 tools/coverage.py`: OK. `python3 tools/exclusions_check.py`: OK.
- e2e: `cd web && E2E_PORT=5187 E2E_OUT=/private/tmp/claude-501/saver-e2e/feedback REPORT_SHOTS=/private/tmp/claude-501/saver-e2e/feedback-shots npx vitest run --config vitest.e2e.config.ts e2e/web_report.spec.ts` passed 2 of 2.
- `make bugs` on the prod copy prints "Open bugs: 0".
- `node tools/bugs.mjs --user <e2e user>` printed the saved report and fetched its PNG. A `fixed` tag, added inside a rolled-back transaction, removed the report from the query.
- Screenshots I looked at:
  - `/private/tmp/claude-501/saver-e2e/feedback-shots/report-sheet.png`
  - `/private/tmp/claude-501/saver-e2e/feedback-shots/report-sheet-empty.png`

Nothing was committed, pushed or deployed.

## Review fixes

An independent review raised 7 findings and 1 minor point. I checked each one against the code. All were real, and all are fixed with tests.

1. **The draft came back after a save.** Typing during a save started a timer that wrote the old draft back after the save had deleted it, under the saved note's id.
   - Fix: the text box is read-only while saving, and typing is ignored then.
   - Each save starts a new generation, and the timer and close() check it. The timer is cleared again after the commit.
   - Test: `report_problem` "does not bring the draft back when typed into / closed while saving". The "typed into" case fails on the old code.
2. **Secrets could reach the note.** The route was stored raw, and the console clipped values before redacting them.
   - Fix: `redact()` is exported and now covers JWTs, `access_token`, `refresh_token`, `provider_token`, `token_hash`, `apikey`, `secret`, `password`, `Bearer …`, `sb_secret_` and `sb_publishable_` keys, and emails.
   - It runs on every value before it is clipped, and on the whole Context and console section.
   - The user's own text loses tokens but keeps emails. That one departure from "redact the final body" is deliberate: a user may mean to write an address.
   - Tests: `console_ring` (2 new) and `report` "never writes a sign-in return…", which covers a `#access_token=` route.
3. **Two "Saver feedback" collections could appear.** That happened when a device saved its first report before its first sync.
   - Fix: the collection id is now `uuidv5(NS_FEEDBACK, "<user_id>:saver-feedback")`, the same on every device. If the device holds that collection deleted, it makes a new one.
   - Tests: `report` (2 new); e2e checks there is exactly one collection holding two reports.
4. **The shortcut missed some keyboard layouts.** Fix: the key also matches by `e.key` "b", and is ignored while `isComposing`. Tests: unit tests for the layout case and for focusing another text box (event prevented, nothing typed).
5. **More tests, as asked:** a drop test; e2e checks that a draft survives a reload, that the next save joins the same single collection, and that Escape returns focus to the opener.
   - That focus check found a real bug: the dialog has no trigger, so focus fell to the page body. The sheet now remembers the opener and focuses it again on close.
6. **A retry could add pictures twice.** Fix: `saveReport` writes nothing when the note already exists. Once the note is committed, later steps cannot report a failure. Tests: `report` (retry adds nothing) and `report_problem` (draft cleanup fails, the toast still says Saved).
7. **Pasting a picture with text dropped the text.** Fix: the picture is attached and the paste is cancelled only when there is no `text/plain`. Test: `report_problem`.

**Minor:** `bugs.mjs` refuses `..`, empty or absolute segments, backslashes, and non-UUID asset ids. Test: `test_bugs.py`, which fails without the guard.

**Re-run results**
- vitest for this feature: 33 passed (console_ring 8, report 12, report_problem 13).
- Tools pytest: 28 passed (`test_bugs` 5).
- e2e `web_report`: 3 of 3 passed on a fresh production build.

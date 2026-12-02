# Notebook block on collection pages (2026-11-29)

User request: "WHY IS EVERY LINE A NEW LINE. Why cant we have notebooks / GROUPED notes. Text box SINGLE where I can paste markdown have it formatted. Have pages. Name pages. Add images. … This should be wrapped in a block."

Also fixes audit **AU-3** (notebook paste), which the coordinator added mid-task.

## What it is

A **Notebook** block on a collection page: a bordered glass sheet in the page's own colors and fonts. Its head shows the pages as tabs.

- **+** adds a page and lets you name it in place.
- Double-click, F2 or the page menu renames a page.
- Drag a tab, or press ⌥← / ⌥→ on it, to move a page. The page menu also has Move left and Move right.
- The page menu deletes a page. The toast has Undo.
- **Open full screen** opens the page in the existing notebook sheet (the overlay).

The open page is the existing notebook editor (`ui/notebook/Notebook.tsx`) in a new `embed` variant: the body only, in the page's colors and fonts. It isn't a fork. Each page is one document: Enter makes a new line in it, and pasted Markdown arrives formatted. Pictures can be pasted, dropped or picked with /image, as the notebook already allowed. The block grows with its text up to `min(70vh, 720px)`, then scrolls inside.

Ways to add one:

- Insert menus ("+" between blocks, Insert above/below, the Insert panel)
- The block dock ("Add a notebook")
- `/notebook` in a page line

Two ways to move text in:

- **Move into notebook**, in a text block's menu: the run of loose lines around that block becomes one page of a new notebook (or of a notebook already on the tab), as Markdown in order. It leaves the page in one undo step. The page is named after the first line when that line is a heading.
- **Move to → Notebooks**, in a card's menu: existing note cards become pages.

Accessibility:

- The block is a region labelled "Notebook, 3 pages".
- The pages are a `tablist` with roving tabindex. ←/→/Home/End open pages, Enter or ↓ moves into the page, and F2 renames.
- The editor is labelled "<name>, page n of N".

## The model, and why

- **No new table, kind or migration.** The block is a `page_blocks` row of kind `row` with `block_props.layout = 'notebook'`. Each page is a **note item** of the collection: `type note`, `title` is the page name, `body_md` is the page. It's placed in the block by its `collection_places` row (`block_id` is the block, `sort_key` is its order), the same way a row holds its items. See `core/page/notebook.ts`.
- **Why places, not an id list in props** (the brief suggested props):
  - Rows don't keep ids in props; they use places. Reusing places gives the same fractional keys, so a page moved on one device and another added on a second both survive. A props array would be last-writer-wins on the whole list.
  - `buildPage` already keeps placed items out of "Everything else", and `moveItems`/undo already work.
  - Deleting the block returns its pages to the page as loose notes (with undo), as deleting a row does.
  - Older builds read an unknown layout as One row, so they show the notebook as a row of its notes.
- **Why note items:** pages sync, are found by ⌘K, keep revisions and Keep/Combine, and show on the Mac as notes of the collection ("the Mac shows the collection as before").
- **Rules in the model:**
  - Only notes (`note`/`text`) are pages. Anything else placed in a notebook counts as unplaced.
  - A notebook is never a smart row.
  - Notebooks aren't containers of cards (`pageContainers`), aren't counted as rows in the page head, and have no "Turn into" or "Duplicate".
- **Undo:** `PageEditor` gained `tx.madeItem` / `tx.trashItem` / `tx.placeItems` and an op `trash`. Adding a page, deleting it, moving it, inserting a notebook with its first page, and "Move into notebook" are each one ⌘Z step. A page made in a step goes to Trash on undo and comes back on redo.

## Paste (AU-3)

Before this work, the notebook's `handlePaste` took only images. Everything else got ProseMirror's stock paste. **Verified:** with the hook off, 4 of the paste tests fail, so text/plain Markdown was not formatted. `ui/notebook/paste.ts` now handles pastes as follows:

- **Plain text** with several lines or with Markdown is parsed as the note is (`core/notes/markdown.ts`). The lines of a paragraph stay one paragraph, with line breaks, not a block per line.
- **Rich HTML** is read by the editor. A table becomes readable text: its rows as lines of a Markdown table, with a separator under the first row. HTML that only wraps lines (a code editor's copy of Markdown) is read as Markdown.
- **Placement, not merging:**
  - A first pasted paragraph continues the line at the caret, unless the text starts with a newline. A last pasted paragraph takes the text after the caret.
  - A heading, quote, code block or divider goes after the line, splitting it at the caret.
  - In a list, pasted lines and list items become items after the caret's item, not its children. They take that list's type. Whatever isn't a line leaves the list at that point.
  - An empty item is replaced.
- **Left to ProseMirror:** Shift-paste, a caret in code, and copies from this app's own editors (`data-pm-slice`).

The audit's cases now give:

| Case | Result |
|---|---|
| (a) HTML heading, list and table at the end of "eggs" | `[eggs] / h2 / [bread, butter] / "| a | b |…" / [milk]` |
| (b) Plain text `\nbread\nbutter\n# Not a heading?` | `[eggs, bread, butter] / h1 / [milk]` |

## Files

**New**
- `web/src/core/page/notebook.ts`
- `web/src/ui/page/blocks/NotebookBlock.tsx`
- `web/src/ui/page/MoveIntoNotebook.tsx`
- `web/src/ui/notebook/paste.ts`
- `web/src/styles/page_notebook.css`
- Tests: `page_notebook.test.ts`, `notebook_paste.test.tsx`, `notebook_block.test.tsx`, `web/e2e/web_page_notebook.spec.ts`

**Small edits**
- `core/page/editor.ts`: trash op, `madeItem`, `trashItem`, `placeItems`
- `core/page/model.ts`: notebook rules
- `ui/notebook/Notebook.tsx`: `embed` variant, `onSaveState`, `label`; `SaveLine` exported
- `ui/notebook/extensions.ts`: paste and table hooks
- `blocks/registry.tsx`
- `BlockList.tsx`: component pick, no Turn into or Duplicate for a notebook, Move into notebook
- `controller.ts`: `pageContainers`
- `PageHeader.tsx`: `tabStats`
- `MoveToRow.tsx`
- `PageDock.tsx`
- `inspector/inserts.ts`
- `editor/SlashMenu.tsx`: one id
- `messages/en.json`: 29 strings
- `page_view.test.tsx`: the dock list gains "Add a notebook"

No migration.

## Tests and verification

Unit tests (46, all pass): `pnpm --filter @saver/web exec vitest run src/core/page/page_notebook.test.ts src/ui/notebook/notebook_paste.test.tsx src/ui/page/blocks/notebook_block.test.tsx`

- `vitest:page_notebook` (12): insert with first page; one-step undo and redo; add, rename, move and delete with undo; only notes are pages; never smart; block delete returns pages; page names; text run; text → Markdown (styles, nested indent); move into a new or existing notebook with one undo.
- `vitest:notebook_paste` (24 cases): Markdown formatted; caret joins and tail; lines stay one paragraph; code-editor HTML; rich HTML; code block stays text; AU-3 (a) and (b); list merge; heading mid-line; empty item; to-do lines; `looksLikeMarkdown`.
- `vitest:notebook_block` (10): region and tab labels; arrows, Home, End and Enter; ⌥-arrows and drag reorder; rename by double-click, F2, Enter and Escape; add and empty state; full screen; registry; no card container; head count; Insert preset and `/notebook`.

Existing suites:

- `src/ui/notebook`, `src/core/notes`, `src/core/page` and `src/ui/page` pass, except failures in files other agents are editing right now: `board_dock`, `board_block`, `page_fx_panels`, `style_panel`, and `page_cards_tab` (untracked).
- `tsc --noEmit`: no errors in my files. Remaining errors are in `e2e/zz_audit_*` and `BoardBlock`/`BoardStage`, which are in progress elsewhere.

E2E, real Firefox on the local stack: `E2E_PORT=5182 E2E_OUT=… LOOK=1 npx vitest run --config vitest.e2e.config.ts e2e/web_page_notebook.spec.ts` seeds its own user and does real ⌘V pastes from the system clipboard (`navigator.clipboard.write`). No hand-built ClipboardEvent. It covers:

1. The dock adds a notebook, with the caret in it.
2. A real paste of 26-line Markdown is one formatted document, and the Mac pulls the right `body_md`.
3. Add and name a page, rename by double-click, ⌥← move, delete and Undo.
4. A real PNG paste shows in the page.
5. Real HTML and plain-Markdown pastes into a list (AU-3), with one ⌘Z for the whole paste.
6. Move 3 loose lines into a notebook, and ⌘Z undoes it.
7. 390 px: no sideways scroll.

Result: see the last line of this file.

Screenshots looked at, 1440 and 390 px: `/private/tmp/claude-501/saver-e2e/notebook-shots/notebook-1440.png`, `notebook-paste-1440.png`, `notebook-moved-1440.png` and `notebook-390.png`.

- The pasted document reads as one formatted page in the page's fonts.
- The tab underline is in the page accent.
- The page head says "7 items" with no "row" for the notebook.
- At 390 px the tabs, "+", "Open full screen" and "•••" fit, with no sideways scroll.
- Only the dark theme was shot: the harness app opens dark. Light uses the same tokens (`--ink`, `--surface`, `--line`, `--accent`) and was not looked at.

Found on the way, not fixed (not my file): at 1440 px a text block's "•••" button sits beside the block dock. A pointer click on the dock's third tile opened a block's menu instead. The spec presses the dock tile by keyboard for that reason.

## Conflicts with the spec

- **None blocking.** LIB-14 lists page text as styled lines. The notebook adds to it on the user's latest instruction, which wins.
- **ADR-0013 §3 should list it:** the `row` props should gain `layout: notebook` (a row of note pages, not offered in a row's layout picker). "Move into notebook" should be mentioned too.
- **Tables:** R-30 and ADR-0017 keep notes to what Markdown holds, so a pasted table becomes text, not a table.
- **The brief vs the build:** the brief asked for props holding page ids. The build uses places, for the reasons above.

## How the one-block-per-line design slipped through

- **Spec Rev 09 (LIB-14, 2026-11-07)** describes page text as styled lines modelled on Craft: titles, headings, body, quotes, callouts, lists and to-dos.
- **ADR-0013 §3** stores each `text` block's `doc` as "ProseMirror JSON of one block". It rejected "one jsonb document per collection page" because concurrent edits would overwrite, and rejected BlockNote because "Tiptap per text block keeps blocks ours". The trade-off was argued for sync and dnd, never for writing.
- **WP-10.15** turned that into "Tiptap runs one small editor per text block". Commit c5ad375 (2026-11-07) shipped `editor/markdown.ts` with "Pasted text becomes one block per line" written as the intended behaviour.
- **Acceptance never wrote prose.** It asked for "add a heading and a divider". The e2e adds one heading through the inspector. The audit found 34 of 36 specs use a seed with no page blocks, and the only paste test asserted mocked `addBlock` calls.
- **The one-document editor already existed.** WP-10.25 / ADR-0017 built it the next day, but only for note items. Pages were never pointed at it.
- So the design was right for arranging cards and never tried for its real use: writing and pasting notes.

## Same pattern elsewhere (too raw or flat for the job)

- **Page lines:** lists only just gained `indent` (E2). Quotes and callouts are one line each, and page text isn't searched (AU-7). Notebook pages are searched, because they're notes.
- **Capture box:** several pasted links become one raw note (AU-6).
- **Board sticky notes:** plain text, with no formatting or paste of Markdown.
- **Row titles and subtitles, and tab names:** single plain lines, which is fine. Tabs don't nest.
- **A collection's own notes:** before this, the only home for grouped notes on a page was loose text blocks. Note cards in "Everything else" can now be moved into a notebook.

E2E result: `web_page_notebook` 7 of 7 passed twice in a row (fresh build, then `SKIP_BUILD=1`). Earlier runs failed on two of my bugs, both fixed: a focus race that stole focus from the page-name field, and the dock click above. They also failed on a local-stack statement timeout, caused by other agents' load.

## Review fixes (independent review, 2026-11-29)

| # | Finding | Verified? | Fix | Test |
|---|---|---|---|---|
| 1 | Two editors on one note (the block and the full-screen sheet) save over each other | Yes. An editor with an edit waiting ignores incoming text, and `editNote` edits this device's unpushed revision in place. | `Notebook.tsx` keeps one live editor per note in the tab. The newest edits. An older one saves what it has at once, goes read-only and says "Open in full screen. Close it to edit here." It edits again when the newer one closes. Two blocks can't show one note, because a note has one place per page. | `vitest:notebook_one_editor` |
| 2 | Moved heading is both the title and the first line; marks; atomic undo | Yes for the heading | A first heading-style line names the page and leaves the body. Colour and highlight marks are dropped by `writeNote`'s mark filter without an error. One ⌘Z restores the loose lines exactly (order, keys, styles, text, colours), removes the notebook and trashes the page. Redo redoes all of it. | `vitest:page_notebook` "…in one undo step"; e2e step 6 |
| 3 | Delete has two undo paths | Yes | `deletePage` tags its history entry. The toast's Undo calls `undoDeletePage`, which is `PageEditor.undoTagged`: the same history entry as ⌘Z, taken out of the history, so whichever comes first wins and the other does nothing. An edit made after the delete stays. The open page's editor closes, saving a waiting edit, before the trash. | `vitest:page_notebook` "undoes a page delete once…"; `vitest:notebook_block_flow` |
| 3b | Overlay open on the page when it's deleted | Pushed back | The overlay is modal, so the block's menu can't be reached while it's open. A note trashed from elsewhere already turns the overlay read-only (`deleted_at`). | — |
| 4 | `add()` has no timeout, and a failed first add leaves `starting` set | Half. `whenPage` already times out after 3 s. | `starting` resets after a failed first page, and the empty notebook offers "New page", which retries. | `vitest:notebook_block_flow` |
| 5 | Paste: no size cap, tables wiring, `RICH` detection | Tables were already wired (`transformPastedHTML: tablesAsText` in `extensions.ts`) and covered by unit and real-paste e2e tests | Above 1 MB the paste is ProseMirror's plain one, with a toast. `plainHtml` now parses the HTML and queries for structural elements, so a tag in an attribute or a comment doesn't count, and `a` must have an `href`. | `vitest:notebook_paste` (size cap, `plainHtml` cases) |
| 6 | Older builds could hide non-notes in a notebook | Pushed back | It's already safe: `buildPage` treats a non-note placed in a notebook as unplaced, so it shows in "Everything else" (or a smart row). | `vitest:page_notebook` "shows only notes as pages…" |
| 7 | 1440 px: the block "•••" covered the dock | Cause below | — | e2e uses a real pointer click again |

**Cause of #7:** in reserve-dock mode on a page without a sheet, the document's edge was at 1328 px. The block menu sits 34 px out (1336–1362) at z-index 2, and the dock tile started at 1357 inside a lane at z-index 1. The menu was drawn over the dock's left edge.

**Fix for #7** (`styles.css`):
- On sheetless pages the document gives up 20 px more. The dock stays in the same place on screen.
- The gutter dock gap is 36 px.
- The dock lane is at z-index 3.
- Probed after the fix: the menus end at 1342 and the tile starts at 1357. The hit test at the tile's centre returns the tile.

**Also fixed:**
- At 390 px the block's corner handle and menu overlapped the notebook's own head actions. The head now keeps 62 px clear, as a row header does.
- Text moved into a notebook opens at its top, not its end.

**Light theme:** the e2e passes 7 of 7 with `LOOK_THEME=light` (`notebook-shots-light/*`) and with `LOOK_THEME=dark`.

**Real library** (local prod copy, Organization → Notes tab, scratch spec, now deleted):
- "Move 42 lines into a notebook" made one page named "Mia" (its first bold line).
- The page holds 6 bold paragraphs and 6 bullet lists, about 748 px tall, scrolling inside.
- No loose text lines were left in the tab.
- ⌘Z restored all 42 lines.
- Screenshots in dark and light, 1440 and 390: `/private/tmp/claude-501/saver-e2e/notebook-prodcopy/`.

**Runs:** the unit suites `src/core/page`, `src/ui/notebook`, `src/ui/page/blocks`, plus `page_view` and `page_polish`: 669 passed. `web_page_notebook` passed 7 of 7 (fresh build, dark) and 7 of 7 (light).

## Sections become named pages (coordinator, 2026-11-29)

The prod-copy run turned the Notes tab's 42 lines and six sections into one page named "Mia". The user asked for named pages, so "Move into notebook" now splits the lines into sections:

- **Section labels:** a heading-style line counts. So does a short body line (60 characters or fewer) that is bold all through, has no list marker or line break, and has list items under it (blank lines are skipped). That second form is what the real Notes tab uses (checked in the local DB).
- **Two or more labels:** one page per section, in order, named by its label, with the label left out of the body. Lines before the first label go on a page named after the tab (the collection's name on the page body).
- **One label or none:** one page, named by the label or else by the tab.

It is still one undo step. The toast says "Moved 42 lines into 6 pages".

Code:
- `core/page/notebook.ts`: `labelOf` and `textSections`. `moveTextIntoNotebook` now takes `fallbackName` and returns `pageIds`.
- `MoveIntoNotebook.tsx`: the toast.

Tests:
- `vitest:page_notebook` (16 tests) gains three section cases: the real data's shape with one undo, lines before the first label, and lines that are not labels (too long, over a paragraph, half bold, a "- " marker, a single label).

Real library (prod copy, light theme):
- Tabs: Mia · Rags & Laundry · Organization / Mindset · Active / Inactive System (Projects, Art, Clothing) · Under the Sink · Pantry.
- Page "Mia" holds its six bullets.
- ⌘Z restored all 42 lines.
- Screenshots: `/private/tmp/claude-501/saver-e2e/notebook-prodcopy/sections-1440-light.png` and `sections-390-light.png`.

Runs: `web_page_notebook` passed 7 of 7. The unit suites passed 669 of 669.

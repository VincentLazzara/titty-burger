# Whiteboard: one toolbar, drag-select, text, notes, columns, groups, height (2026-11-29)

Bug list items W1–W5 in `../2026-11-29-first-use.md`. The user's notes: three toolbars with the main one "right in my face", a sidebar, undo/redo buttons, a tutorial, several add-image buttons, tooltips that don't help, "Cant drag select item", "Tapping on text to change the font or editing text is absolutely … atrocious", "Needs columns. Notes. Make it like milanote", grouping in a glass cell, "Needs expandable height".

Reproduced on the local copy of the real library (the Organization board: 37 elements, 29 of them single-line texts, at the board's fitted zoom of 14–22 %) in Firefox, with real mouse and touch gestures and screenshots at 1440 and 390 wide.

## Root causes

### Drag-select ("Cant drag select item")

Excalidraw's marquee isn't broken, and nothing of ours swallows the press on bare canvas. A mouse drag and a touch drag started on empty canvas on the real board both drew a box and selected 18 elements. dnd-kit only listens on the block's grip, the default tool is Select, and a probe of 6,966 points over the board found 87 % of it reaching the canvas.

Drag-select failed in use for four reasons:

1. **Almost every press landed on something.** The board fits its content, which put the Organization board at 14 % zoom. Excalidraw counts a press within 8 screen px of an element as a hit on it. With 29 tightly stacked text lines, 43 % of the content's area was "on" some line. A drag started beside the lines grabbed a line and moved it instead of drawing a box. The board's data shows this: its text sizes are 23.7, 29.2, 34.1, 47.6, 55.4 and 64.6 px. Those come from dragging resize handles, not from a size control.
2. **Pasting made one element per line.** Excalidraw splits pasted plain text at every newline. A pasted list became a column of thin, separate hit targets, and that's why the user then needed to select them all.
3. **The chrome took most of the board.** On a 480 px board, the 44 px title bar, the 82 px top dock, the hint row and the zoom/undo footer left about 250 px of canvas. Dead zones took more of it: the hidden Excalidraw toolbar row still caught presses (510×44 px), and so did the resize strip over the bottom 9 px.
4. **A selection couldn't be edited as one.** Excalidraw's properties panel was a column at the board's left edge, capped at `height − 166` = 270 px. Font size and alignment sat below the fold, in a panel that scrolled inside a page that scrolled.

### Text editing

Selecting and editing text was Excalidraw's default, but changing it went through that cramped left panel. On a phone it went through the "edit" button in a bottom bar. New text was Excalidraw's hand lettering, and every pasted line needed its own edit. Nothing near the text said what could be changed.

## What changed

All of it is in `web/src/ui/page/board/` and `blocks/BoardBlock.tsx`.

1. **One toolbar** (`BoardDock.tsx`, `board.css`). A compact glass dock is pinned to the bottom right, or the bottom centre on a board narrower than 640 px. It holds Select V, Hand H, Note N, Column C, Text T, Shape (one tile with Rectangle/Ellipse/Diamond/Line), Arrow A, Draw P and Eraser E. After those come the one "Add from collection", a zoom readout that fits the board (⇧1), and full screen. A narrow board keeps 5 tiles plus a menu.
   - Each tip shows the tool's name and its key ("Note", N).
   - Excalidraw's menu, toolbar, properties panel, zoom/undo bars, help button, library button and sidebar, hints, welcome screen and "scroll back" are hidden, and none of them is rendered by us any more.
   - The board's title bar is gone. The title is a small glass label at the top left that shows on hover, while you name the board, and in full screen.
   - Undo, redo and lock stay on the keys (⌘Z, ⇧⌘Z, Q), and the right-click menu stays.
2. **Drag-select** now has room and targets. The canvas is the whole board. A paste of text becomes one note. The new selection bar edits everything a marquee or shift-click selects. The view no longer jumps after your first edit: a fix keeps re-fitting to the first sync only.
3. **Text** (`SelectionBar.tsx`). A small glass bar stands above the selection, or below it when there's no room. It has the font from the board's set (Sans, Hand, Code, Bold), S/M/L/XL, ink and paper, alignment, Group/Ungroup, and Open for a pinned item.
   - Every change reaches all selected texts and the text inside selected notes and shapes. Text is re-measured, and notes refit to it.
   - Its buttons don't take focus, so a size changes while you're typing.
   - A single click selects, and a double-click or Enter edits in place, as in Excalidraw. New text uses the sans.
4. **Grouping** (`notes.ts` `groupPlan`/`ungroupPlan`). ⌘G or the Group button puts a rounded glass cell behind the selection, in a new group, so everything moves as one. ⇧⌘G or Ungroup removes the cell and the group.
5. **Notes and columns** (`notes.ts`).
   - A note is a rectangle at 240 px with its text bound inside, laid out left and top. Excalidraw wraps the text and grows the card. The stroke uses the paper colour, so the text gets a margin.
   - A column is a frame. Its name is the column's title, and its tinted ground is drawn under the canvas in the page's colours. Its cards stack in order (`layoutColumns`) when one is dropped in, placed in it, moved, or grows, and the column grows with them.
   - Everything is made with `convertToExcalidrawElements` and versioned with `newElementWith`, so it syncs through `scene.ts` like any element.
6. **Height.** The handle is now a visible pill under the board's edge, clear of the canvas, with a tip. Drag it, use the arrows, or double-click to reset. The height is stored in the block's `height` prop. Full screen moved to the dock.

## Tests

- `vitest:board_notes` (new, 16): notes, containers, text placement, paste→note, text targets, selection info, group/ungroup plans, column stacking, column membership and grounds.
- `vitest:board_selection_bar` (new, 10): text controls and pressed state, the font menu, colours, group/ungroup keys, Open, keeping focus, and placement.
- `vitest:board_dock` (rewritten, 15): the 12 tiles and their keys, the tip text, custom tools, the shape tile, picker, zoom/fit, full screen, the narrow dock, and that Excalidraw's chrome is hidden.
- `vitest:board` (updated, 5): no title bar, the label, the height handle's tip, keys staying on the board, and the 12-tile skeleton.
- `e2e:web_board_tools` (new, 9 real-gesture tests, server rows checked):
  - one toolbar at the bottom right and zero Excalidraw chrome;
  - Note tool, type, wrap;
  - marquee of 3 texts from empty canvas, then L and Hand for all;
  - click, then shift-click;
  - double-click edits in place and XL applies while typing;
  - Group cell moves as one, and ⇧⌘G removes it;
  - column: drop a note in, then place a note in it, and both stack;
  - ⌘V of a 4-line list makes one note;
  - drag the height handle, stored as 640.
- `e2e:web_board` (updated): Open is now in the selection bar.

## Verification

- `pnpm --filter @saver/web exec vitest run src/ui/page/board/`: 7 files, 108 tests, all passed.
- Full web unit suite: 2,962 passed. The failures are all outside the board files:
  - `no_native_titles`, on `NotebookBlock.tsx:268`. The `title=` I first put on the height handle is now a Tip.
  - `effects.test`, plus block-menu and tab tests, all in files other agents are changing.
- `tsc --noEmit -p .`: no errors in the board files or the board specs.
- `eslint` and `prettier --check` pass on every file I own.
- e2e on port 5183, with `E2E_OUT=/private/tmp/claude-501/saver-e2e/board`, on the final build: `web_board_tools` 9/9 and `web_board` 2/2.
  - One earlier run failed the first test with "board never loaded". It came right after the Docker VM restart and a fresh build. The rerun passed with no change.
- Screenshots I looked at are in `/private/tmp/claude-501/saver-e2e/board-shots/`:
  - Before, on the prod copy: `a-board-1440.png` (title bar, top dock, menu, Library, hint row, zoom/undo bar, help), `c-marquee-after.png` (the cramped properties panel), `d-board-390.png`, `f-touch-after.png`.
  - After, on the prod copy: `n2-marquee-bar.png` (17 elements drag-selected, one bar), `n3-tip.png` ("Note N"), `n4-board-390.png` (bottom-centre dock, the bar scrolls).
  - After, on a seeded board, dark and light: `l2-grouped-dark-1440.png` (a column with stacked notes, a glass cell, Ungroup), `l3-colour-light-1440.png` (ink and paper), `l4-board-light-1440.png`, `l5-board-dark-390.png`, `l6-select-light-390.png`.

## How this slipped through

- **The third-party UI shipped with its defaults, hidden piece by piece.** Excalidraw's toolbar was hidden but kept for its grid, its hints were moved, its undo got a "Board" tag, and its library stayed. Each piece was a reasonable patch, and nobody counted the bars that were left.
- **Tests checked presence, not use.**
  - `board_dock.test` asserted tile names and read CSS rules.
  - `web_board` drew one rectangle on an empty board at 100 % zoom.
  - No test selected several elements, changed a font, or worked at the zoom and density of a board with real notes on it.
- **The data was empty.** Every board test started blank. The user's first board had 37 elements, pasted line by line.
- **Designs were judged at full screen or on a fresh board,** not on a 480 px board in a page.

## Same pattern elsewhere

- **Paste splitting per line:** Excalidraw did it here, and the page editor does it too (E2, every pasted line a block). Any paste target should keep a pasted list together.
- **Undo/redo buttons:** the page header still shows its own buttons (`PageHeader.tsx`), where the user wants commands.
- **Native `title=` tooltips:** `NotebookBlock.tsx:268` still has one (`no_native_titles` fails).
- **Other embedded editors with default chrome:** `ui/notebook/SketchPad.tsx` (its own toolbar and undo) and Tiptap's menus deserve the same "how many bars do you see" check.
- **Tests that read CSS or check that an element exists** without doing the task: the "seam" tests across the app should perform the gesture.

## Review fixes

An independent review found six problems and asked one question. I checked each before fixing it.

1. **A glass cell in a column was left behind.** Confirmed: `layoutColumns` restacked each member on its own. Now any group in a column (a cell and what it holds, or a plain group) stacks as one card by its box, and all its members move by the same amount.
   - While testing this I found a second cause. Excalidraw sets a dropped card's `frameId` but not its bound text's, so `groupPlan` saw two frames and gave the cell no frame. The cell's frame now comes from the cards.
   - Tests: `board_notes` "stacks a group in it … as one card" and "whatever their bound text says". `web_board_tools` now groups the two stacked notes in the column with ⌘G and checks that the cell holds them at the column's top.
2. **Hidden Excalidraw features could trap focus.** I checked each one in Excalidraw 0.18:
   - ⌘F opens the search sidebar and focuses its hidden field.
   - I, ⇧S and ⇧G open the eyedropper. It draws outside `.layer-ui__wrapper`, so it shows and catches the pointer.
   - ⌘⌫ opens the clear-canvas confirm dialog, which also draws outside the wrapper.
   - ⌥/ opens stats.
   - The command palette isn't mounted at all, because App only renders it when it's passed as a child. "0" is the eraser's number key; 0.18 has no library key.
   - Fix: `keys.ts` `boardKey` takes all of these in the capture phase, ⌘/ and ⇧⌘P included. If the sidebar, a properties popup or stats opens anyway, `onChange` closes it.
   - Tests: `board_keys` (4), and the e2e "⌘F, then N" (no sidebar, no focused field, and N still takes the Note tool).
3. **Too many writes from layout.**
   - Layout now skips while text is being typed and runs once when the typing ends.
   - After a remote apply it already wrote only when `layoutColumns` moved something. Layout is deterministic, so two browsers converge with no back-and-forth.
   - Its writes use `CaptureUpdateAction.NEVER` and never set `touched`, so they don't count as user edits: no undo entry, and the view keeps fitting.
4. **`restyle` could change the wrong elements.** It now reads the selected ids and the text being typed before it waits for the font.
5. **⌘G could fall through to Excalidraw.** ⌘G and ⇧⌘G are now always the board's, never Excalidraw's cell-less grouping or the browser's "find again". A plain Excalidraw group gets a cell and keeps its id, and the bar offers both Group and Ungroup for it.
   - Tests: `board_notes` "gives one of Excalidraw's own groups its cell", `board_selection_bar` "offers both".
6. **A column deleted remotely while a note in it is edited.** A remote change waits while you type and merges when you finish. `repairScene` now runs on every remote apply and on load:
   - an element whose frame is deleted leaves it;
   - a text whose card is deleted is unbound but kept, since a conflicting edit is never dropped;
   - stale `boundElements` lists are fixed;
   - a note's text goes back onto its card, and the card grows to fit it.
   - Repairs get new versions, so they're written and every browser ends up the same. Tests: `board_notes` "a merge repaired" (3).

**The question about `mergeRemote` (`core/page/board.ts`, not changed here):** it merges element by element and knows nothing of bindings or frames. If one browser edits a note while another moves or deletes its column, the merge can combine the moved card with the old text position or height. It can also leave a text bound to a deleted card, or an element in a deleted frame. Those are exactly the cases `repairScene` fixes after each merge. Column layout then works out positions again from where the cards sit.

**Verification after the review fixes:**
- Board unit tests: 8 files, 118 tests, all passing.
- `web_board`: 2/2.
- `web_board_tools`: 9 of 10. The one failure is a real seam bug I found while testing these fixes.

**The seam bug:** `ui/page/editor/BlockSelection.tsx` belongs to the page-editor work, so I've reported it rather than changed it. Its pointerdown runs in the capture phase on the page's block list. It treats a Shift-click anywhere inside a block as "select blocks from the focused one", and that includes a Shift-click inside the whiteboard. So shift-clicking a second element on the board does three things:
- it selects the board block on the page;
- it moves keyboard focus to the page's hidden text field;
- it sends ⌘G and Delete to the page, so Delete would remove the whole board.

The fix is one line in that file: return early when the press is inside `[data-board]`. The shift-click test now also checks that focus stays on the board. It stays red until that fix lands. The column-group test selects with a drag, so it doesn't depend on this bug.

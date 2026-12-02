# ADR-0017 — Notes as notebooks, kept as Markdown

Status: Confirmed 2026-11-08 (user direction, feedback F13; spec Rev 11, LIB-17, LIB-09 amended)

## Context
The user: quick notes and typed text have "VERY bad editing controls, essentially a comment box wayyy to the right", while the collection page editor is "VERY good"; a note should edit "like a notion note. Input images, etc. Even draw a little thing with a pencil … feel like its own notebook."

Today a note's text is `items.body_md`, edited in a plain textarea in the overlay's details column (WP-10.5) and saved as note revisions, so two devices editing apart keep both versions (TEST-18). The Mac edits the same field as Markdown source with live styling (`NoteTextView`, `NoteFormatting`: headings, `**bold**`, `_italic_`, lists, links, code), and the extension's quick note writes the same Markdown. Collection pages store their text blocks as Tiptap documents in `page_blocks`, which the Mac never reads.

## Decision
- **The note stays Markdown in `body_md`.** The notebook is one Tiptap editor over the whole note, reusing the page editor's slash menu, floating toolbar, Markdown shortcuts and extensions, limited to what Markdown holds: headings 1–4, paragraphs, bullet, numbered and to-do lists, quotes, code blocks, dividers, links, bold, italic, strike, inline code, images and sketches. Markers match SaverCore's `NoteFormatting` (`**`, `_`, `~~`, `` ` ``, `- [ ]`), pinned by `tools/fixtures/note-format-cases.json`, which SaverCore's tests and the web's read.
- **Untouched text is never rewritten.** The parser keeps each block's source; a save writes the blocks the user changed and copies every other block byte for byte. Opening and closing a note writes nothing. A single newline in a paragraph is a line break and is written back as a single newline, so Mac notes keep their lines. Text the parser does not understand stays as text.
- **Images and sketches are assets of the item** (migration `0030_note_assets.sql` adds roles `note_image` in the originals bucket, `sketch` and `sketch_data` in the derived bucket), uploaded through the BlobStore. Markdown: `![Photo](saver-asset:<asset id>)` and `![Sketch](saver-asset:<png id> "saver-sketch:<json id>")`. The Mac shows these lines as Markdown source; deleting a line there removes the picture from the note and leaves its asset until the item is purged.
- **Sketches** use perfect-freehand (already a dependency): strokes as JSON (`sketch_data`), a 2× PNG (`sketch`) for every reader that cannot draw them.
- **Saving and conflicts are unchanged:** the note saver writes `body_md` through `account.editNote` after a 450 ms pause, which records a revision; a conflict shows both versions with Keep and Combine.
- **Where it opens:** a note, quick note, idea or quote opens as a notebook in the overlay's main pane; any item's note can open as one from the details column; Expand fills the window.

## Consequences
- The Mac needs no change and shows a faithful source view of web notes; `scenario:note_markdown_mac` (Swift driver) edits a web note on the Mac and the web keeps its pictures.
- Rich features without Markdown (colors, highlights, callouts, captions) stay in collection pages, not in notes.
- A Markdown round-trip suite becomes part of `make test-web`.

## Alternatives considered
- Storing a Tiptap document beside `body_md`: two sources of truth for one note and a merge problem on every Mac edit.
- Notes as one-row collection pages: the Mac would lose the note's text.
- Inline base64 images in Markdown: notes would grow past what sync and search handle well, and the Mac view would show long data strings.

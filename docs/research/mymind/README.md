# mymind — how it works (research, 2026-10-24)

Research into mymind (access.mymind.com) to inform an upgraded Saver interface. This records what mymind does and how; it is not a spec. The spec (`capture-extension-product-notes.md`) still wins wherever the two disagree (see "Conflicts with our spec").

## Evidence

Everything under `raw/` and `evidence/*.json` stays on this Mac (git-ignored, see Legal note).

| Id | What | Where |
| --- | --- | --- |
| E1 | Help center, 94 articles in 9 categories, crawled as text | `raw/help/*.md`, index `raw/help/_index.json` |
| E2 | Public API reference, 21 pages | `raw/api/*.md` |
| E3 | Blog posts: API launch (2026-07-30), Serendipity v2 (2024-02-27) | `raw/blog-*.html` |
| E4 | Web app source as served by its CDN, `static.accelerator.net/134/1.0.0/`: 37 ES modules (unminified) and `app.css` (618 KB). Import graph crawled from `scripts/app.js` | `raw/bundle/`, SHA-256 in `evidence/bundle-sha256.txt` |
| E5 | REA static analysis of E4 (30 first-party modules, vendor libraries excluded). Evidence `ev_ea309f7c20946263c2e28d76ea9283e6f20e4f3927ef2bda87103fed5bcb3bbb` (parent), summary view `ev_fb9a3a1d…3d4` | `evidence/rea-web-app-static.json` (64 MB, local only) |

**Not captured:** the signed-in `/everything` view. Without a session it redirects to `/signin`. Card markup is rendered on the server and streamed as MessagePack (`GET /cards`, `Accept: application/msgpack`, items `{html, json}`), so card HTML templates are not in E4. Screens below are reconstructed from code, CSS and help text, not observed. A passive capture of a signed-in session (user signs in, REA observes) would close this gap.

Labels: **[O]** observed in the artifact or docs · **[I]** inferred.

## Product model

- **One stream, no folders.** Everything is a "card" (API: object) in a single reverse-chronological grid, "Everything" [O E1 68, E2 objects]. Order is by `bumped`: re-saving the same URL/blob/content bumps the existing card instead of duplicating; new tags merge in; a new Mind Note is added only if none exists; editing a note bumps it [O E1 98, E2 objects].
- **Typed cards ("smart bookmarking").** The server classifies each save and renders a type-specific card: article, product (price), book (cover, rating), movie/TV, recipe, real estate (price, beds, baths), quote (with attribution after a dash), highlight, note, todo, palette (hex codes), PDF/document, video, tweet/Instagram/Reddit/Threads/Bluesky/TikTok post, GitHub repository, Wikipedia, app, podcast, music, video game, business/place [O E1 61, 62, 109; E4 `app.css` `mymind-card.<type>` selectors; E2 entities: Schema.org `@type`].
- **AI tags + manual tags.** Every card gets automatic tags; users add manual tags; a Tag Manager merges/deletes both [O E1 51, 78, 79].
- **Spaces.** Named, colored collections. *Regular* spaces take cards manually; *Smart* spaces are saved searches that update live. Created from a search with "Save as Smart Space" [O E1 46, 70; E2 spaces: name unique, color, ≤10,000 objects per space, ≤100 spaces per object].
- **Top of Mind (TOM).** A pinned strip under the search bar; drag a card there to pin, drag down to unpin; ordered slots (API `POST /objects/:id/pin {position}`) [O E1 45, E2 objects; E4 `mymind-top-of-mind`, `--tom-item-width: 100px`].
- **Serendipity.** A ~2-minute full-screen resurfacing session: one old card at a time, ← forget (to Trash), → keep; can open the card to add notes/tags [O E1 44, E3]. Rendered with WebGL (`serendipity_ogl.min.js`) with sound [O E4, E3].
- **Hidden cards.** Tags `Private`, `NSFW`, `Hidden` remove a card from the grid and search; only an explicit search for the tag shows them [O E1 32; E4 `getGridObjects` filters `isPrivate`].
- **Trash.** Soft delete, 30 days, reached by searching "Trash" [O E1 40, E2].
- **Completion.** `completed` flag drives "read later/read", "watch later/watched", "buy later/purchased", "listen later" chips with fixed colors [O E1 116; E4 `--read-later-color` etc.].

## Interface (web app)

Routes [O E4 `app.js` Router]: `/everything` (main grid), `/spaces`, `/spaces/{id}`, `/things/{id}` (card detail), `/trash`, `/bookshelf`, `/serendipity`.

1. **Search bar is the navigation.** No sidebar. A single bar at the top (`mymind-search-bar`), focused with Enter, Esc resets [O E1 65]. Under it, a suggestions bar shows Spaces and "Stacks" (type filters, ordered by use) [O E1 62; E4 `mymind-search-suggestions-bar`, `showSpaces()`].
2. **Query chips ("Deep Search").** Typing a term and pressing Enter turns it into a chip; the next term narrows (AND). Recognized chips get colored labels: type ("articles"), date in natural language ("last week", "May 19th" → "Time Travel" label), tag (`#tag`), `site:`, `object:`, `text:`, `format:`, `-exclude`, `"phrase"`, `||` OR [O E1 35, 48, 53, 85, 95, 116; E4 `search.js`, `nlp.js`, `SearchSuggestions.js`].
3. **Masonry grid.** Shortest-column placement; column count = round(window width / card width); default card width 400 px, user-selectable density stored in `localStorage.cardWidth`; gaps 25 px horizontal (20 px ≤ a breakpoint, 10 px on small screens), 20 px vertical on desktop; mobile 2 columns (optional 1). Virtualized: only cards in the visible band are drawn; first 250 cards drawn before the stream finishes [O E4 `grid.js` `GridHelper`, `modules/layouts.js` `MasonryLayout`, `visibleInBand`; `app.js` `initialDrawCount`].
4. **Cards carry almost no chrome.** Media first; title/source under it; type-specific bits (price, rating, beds/baths, quote attribution, palette swatches) [I from CSS selectors and E1 61]. Hover reveals actions (Beautify on products, Same Vibe) [O E1 115; E4 `mymind-beautify-button`, `same-vibe-button`].
5. **Note composer is the first grid cell.** Press N; ⌘↩ saves; selection toolbar for bold/heading/link/highlight/checklist; markdown shortcuts; `/` slash menu; `[[` links notes (Mind Links, backlinks shown) [O E1 49, 30, 111; E4 `NoteComposerCard`, `slashMenu.js`, `graphMenu.js`, `mymind-backlinks`]. Unsaved drafts are kept (`DraftsController`) [O E4].
6. **Card detail is a large overlay**, not a page swap: media on the left, a sidebar (`mymind-card-sidebar`) on the right with title, source link (top right), saved date (relative; exact on hover), TLDR, tags (Enter focuses the tag field), Mind Note, Spaces, actions. ← → move between cards, Esc closes [O E1 60, 64, 65; E4 `mymind-card-detail`, `mymind-card-sidebar`, `mymind-tldr`, `mymind-card-note`].
7. **Focus Mode** for long notes: full-screen, minimal editor (⌘⇧F) [O E1 49, 65; E4 `mymind-focus-mode-editor`].
8. **Reading Mode**: archived, de-cluttered article inside the card (`mymind-reader`) [O E1 67].
9. **Bulk select**: Shift-click cards; a toolbar appears at the top with Delete, Add to Space, Tag [O E1 39; E4 `mymind-bulk-selection-toolbar`].
10. **Drop to save**: drag files onto the window (`main.dragOver`), Mac dock/menu-bar icon (≤64 MB) [O E1 113; E4 `app.js`, `uploading.js`].
11. **Visual language** [O E4 `app.css` `:root`]: white/very light grey surfaces (`#fff`, `#f0f2f5`), hairlines `#E1E1E1`, single accent orange `#ff5924`, highlight yellow `#fff6aa`, card meta grey `#909CAE`, soft layered shadows, ease `cubic-bezier(0.25, 0.1, 0, 1)`, 80 px gutters, 60 px bar. Type: Nunito (UI), Louize (serif display), Charter (reading), IBM Plex Mono / Space Mono. Dark mode via `.dark`; detail views tint their surface from the card's dominant color (`--dynamic-surface-color`).

## API (public, beta since 2026-07-30)

Base `https://api.mymind.com`, bearer token signed with an access key, `User-Agent` required, errors RFC 9457. Keys are Read only or Full access. Credit-metered. Resources: Objects (CRUD, blob/content/screenshot/thumbnail, notes ≤100 (app shows `notes[0]`), tags, spaces, pin/unpin, soft delete/restore, JSONL streaming, `?include=embeddings`), Spaces, Tags, Search (Lucene-like: `&&`, `||`, `-`, `"phrase"`, `prefix*`, fields `tag: type: title: author:`; optional `semantic`, `similarTo`, `rerank`), Entities (WIP, Schema.org types). MCP for Claude/ChatGPT etc. [O E2, E1 108].

## Conflicts with our spec

The spec excludes these mymind features; an upgraded Saver interface must not copy them unless the spec changes:

| mymind | Our spec | Rule |
| --- | --- | --- |
| Same Vibe, Vibe Search, `semantic`/`similarTo` search | "No semantic AI search" (LIB-07 line 294, exclusions line 117, `tools/exclusions_check.py` term `semantic`) | excluded |
| TLDR / Advanced AI Summary of saved pages | "AI summaries of saved articles" excluded (line 11, 117) | excluded |
| AI tags written onto cards automatically | AI output never writes tags (agent brief, TEST-22) | excluded; our tag rules are user-defined |
| No folders, search-only navigation | Sidebar → grid → inspector on Mac (line 316), collections, Inbox (LIB-05, line 250–258) | keep our sidebar; search chips can sit on top |
| Achievements / MindStones | user said ignore | not studied |

Adoptable without conflict (all are presentation or user-driven): masonry density control, media-first cards with type-specific details, chip-based query bar with natural-language dates, smart collections as saved searches, pinned strip, resurfacing session, bump-on-resave, hidden-by-tag, large detail overlay with arrow-key paging, first-cell quick note, focus mode, bulk toolbar, dominant-color detail surface.

## Legal note

E4 is mymind's copyrighted code, CSS and assets (including licensed fonts such as Louize). We study it for behavior and layout ideas; we do not copy its code, CSS, icons, images or fonts into Saver. The raw captures stay on this Mac (`.gitignore`).

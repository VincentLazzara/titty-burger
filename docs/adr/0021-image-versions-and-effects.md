# ADR-0021 — Image versions, hosted cut-outs and image effects

Status: Accepted 2026-11-16 (user direction, 2026-11-15: "can you make the image cutout model not be local? Have an image edit pipeline. make it save the original. and the cutout. … preferabbly flux"; then "style functions/ image effects. Risograph, ascii, overprint. Bitmap. Inkbleed. Halftone. CRT Screens. Nosiey halftone. … Dithering. Etc. We should be able to apply these to images. or headers. or backgrounds"; chose "Always bake" and "Everywhere, with a version picker"; approved the editing UI mockups and fal.ai: "I like that. Lets do that."). Supersedes ADR-0014 §1 (where the model runs), §5 (model files) and §6 (CSP for WebAssembly); the rest of ADR-0014 (queue, treatment, catalog cards) stands. Amended 2026-12-01 (user direction): cut-outs are on by default with no prompt (Decision, Settings).

## Context
- **The browser cut-out model is too heavy.** The web library downloads a 115 MB BiRefNet graph and a 14–27 MB ONNX runtime before its first cut-out. The user sees "Getting the cut-out model: 90%".
- **FLUX can't make the alpha.** Research on 2026-11-15 (a deep-research run, every claim checked three times) found that no hosted FLUX endpoint produces a transparent cut-out; FLUX Kontext, FLUX.2 and FLUX Tools all return RGB. The standard approach is a dedicated matting model, with a FLUX edit before it when one is wanted.
- **fal.ai fits the preference for FLUX.** It hosts BiRefNet v2, the model family the browser runs today, and also FLUX Kontext and FLUX.2, under one key.
- **Effects are a new kind of edit.** The user wants print and screen effects on images, page headers and page backgrounds, always saved as a new image, with the original untouched. An item keeps a set of versions, and the user picks which one shows everywhere.

## Decision

### 1. Image versions (data)
- **Two new asset roles, both in bucket `derived`:**
  - `cutout`: the raw transparent cut-out, at work size (≤ 2048 px), made from the cover's own RGB and fal's mask.
  - `effect`: a baked effect.
- **Three new create-only columns on `assets`:**
  - `source_asset_id`: the asset it was made from. It must belong to the same item; the server checks this.
  - `label`: only a name the user typed; null otherwise.
  - `edit_params`: a JSON object. For an effect: `{effect, preset, params, v}`. For a cut-out: `{run, model}`.
- **Version names come from the data.** The displayed name is built from `edit_params.effect` and `.preset` through the string catalog, so a version is never a silently substituted, unlabelled image.
- **New acquisition value `edit`,** for images the browser bakes.
- **Clients may delete an `effect` asset**, and only that role; every other asset stays undeletable. The server refuses to delete the item's shown version.
- **`items.shown_asset_id uuid`:**
  - Last writer wins, written by clients.
  - Null means today's rule.
  - When set, it must name a live, uploaded image asset of the same item, with role `original`, `screenshot`, `preview`, `polished`, `cutout` or `effect`.
  - Purging an asset clears it.
  - "Use original" in the new UI writes `shown_asset_id = cover` and leaves `polish_params.use_original` alone.
- **One rule for what an item shows, in one function per layer.**
  - The asset `shown_asset_id` names, when it is valid.
  - Otherwise today's rule: the newest uploaded `polished` asset unless `use_original`, for products and auctions, kept while a re-run is pending (phase-7 QA #2); else the thumbnail, cover or original. Amended 2026-11-16: SaverCore currently also requires `polish_state` ready, and moves to this rule in the Mac WP.
  - The cases are pinned in `tools/fixtures/shown-image-cases.json`.
  - The web reads that file now. SaverCore adopts it in a Mac WP; until then the Mac shows today's picture. The local schema migration that WP adds must re-fetch items whose `field_versions` has `shown_asset_id`, because RowCodec drops unknown columns.
- **Versions never use role `thumbnail`.** Status rules and the Mac treat every thumbnail as required or as the main picture. The status rules are unchanged: versions are never required.

### 2. Hosted cut-outs
- **The polish job queue stays.** The browser queue (ADR-0014 §2 and §4) still claims polish jobs in a library tab.
- **What it does per job:**
  1. Decodes the cover and flattens it on white at work size, as before.
  2. Encodes that work image as a JPEG data URI.
  3. Posts the data URI with `job_id` and `claim_token` to the new Edge Function **`cutout`**.
- **The function:**
  - Authenticates the caller's JWT.
  - Calls `polish_cutout_begin_mine` with the caller's JWT. That RPC needs the caller's running polish job with a matching claim, enforces a per-user daily cap (default 300), and records the attempt in the unsynced table `app_private.cutout_calls`.
  - Forwards the data URI unchanged to `fal-ai/birefnet/v2` with `sync_mode: true` and headers `X-Fal-Store-IO: 0` and a short object lifecycle, so fal keeps neither the input nor the output.
  - Checks only the first bytes of the returned PNG (signature, IHDR size, colour type), without decoding it all, because of the 2 s CPU limit.
  - Returns the mask to the browser.
  - Never logs the key or any image data.
- **Then the browser:**
  - Takes the mask, runs the existing treatment (size normalisation, padding, shadow, mask guards).
  - Composes the raw cut-out from the cover's RGB and the mask's alpha, keeping SHOP-07: the cover's colours are never changed.
  - Uploads both images.
  - Completes with `polish_complete_mine`, which now takes an optional `cutout` object. The server sets each asset's `source_asset_id`: cut-out → cover, polished → cut-out.
- **Re-using a stored cut-out.** `job_inputs` hands the claimer the newest stored cut-out of the same cover and `polish_params.run`. A padding or shadow change composes from it without calling fal; Re-run bumps `run` and calls fal again. This replaces the kept-mask cache (`masks.ts`).
- **Errors.** A fal outage, a missing key or the daily cap releases the claim (`release: true`), so no attempt is used up and the queue pauses. An unreadable or too-large image fails for good, and the card keeps the original. Other errors are passing failures with the job's backoff.
- **Removed:** the ONNX model, its build steps (`make cutout-model`, `tools/cutout_model.py`, `tools/cutout_graph.py`, the vite copy step), the model loader, the engine choice, the download size and progress UI, and `onnxruntime-web`. A one-time cleanup deletes the old model cache and the kept-mask caches.
- **`'wasm-unsafe-eval'` stays in the CSP** (amended 2026-11-16): Excalidraw's font subsetting (HarfBuzz) calls `WebAssembly.instantiate` when a board is exported or copied.
- **Settings.** The cut-out switch stays, and says that product photos are sent to fal.ai to be cut out. Amended 2026-12-01 (user direction): cut-outs are on by default in every browser and nothing asks first; Settings has one switch, "Cut out product photos", with no text about fal.ai. The user, of the consent card added in the WP-10.68 review (2026-11-17): "gets prompted EVERY fkn time. why would it NOT be on? Why would I care about that text? Why would we go through the effort of coding it if the answer is NO?" (`21-decisions-and-risks.md` C-20).
- **Scope.** Only products and auctions get cut-outs, as before. Other images get effects but not cut-outs in this ADR.

### 3. Effects (web)
- **The engine is pure TypeScript functions on RGBA pixels** (`web/src/core/effects/`), running in a dedicated Web Worker. They are deterministic for the same input and parameters, and tested in Node with pinned output hashes.
- **The effects:**
  - halftone (dot, line or square, with an angle);
  - noisy halftone;
  - riso: 1–3 multiplied inks on paper, with misregistration and grain;
  - overprint: offset dot screens of 2–3 inks;
  - dither: Bayer 4 or 8, Floyd–Steinberg or Atkinson, with a palette of 2–4 colours;
  - bitmap: a 1-bit threshold;
  - ink bleed;
  - ASCII;
  - CRT: an RGB pixel grid, scanlines and glow, or a tinted monochrome.
- **Sizes scale with the image.** Each parameter that is a size is stored relative to a 1000 px long side, so a preview and its baked file match.
- **The editor sheet** follows the approved mockups (Design artifact "Image Effects Editor", 2026-11-15):
  - a live preview, a "Compare with original" slider and a "Show original" toggle;
  - an effect grid showing the item's own photo in each effect;
  - presets, with 2–4 controls per effect;
  - ink and paper slots, with a library of 10 riso inks and 4 papers;
  - "Save as new version", which renders at full size, at most 2048 px on the long side.
- **The output file** is lossless WebP when the browser keeps every pixel exactly, else PNG. It is uploaded as an `effect` asset, and once the server marks it uploaded, the item's `shown_asset_id` points at it. The server refuses a shown version that is still pending.
- **The item panel gains a version strip:**
  - Original, Cut-out and each effect, plus "New effect".
  - Clicking a version previews it; "Show this on the card" makes it the shown version.
  - The version menu has: Remake from these settings, Download PNG, Use as page header, Delete version.
- **Remake.** A baked version can't be adjusted in place. "Remake" reopens the editor with that version's `edit_params`.

### 4. Headers and backgrounds (web)
- **Headers.** The page header picker gains an Effect tab: effect tiles, page colours or riso inks, and a size control. Saving writes a new `collection_media` image and points the page at it; the previous header row is kept.
- **Backgrounds.** The page background picker gains an image background with an effect, a pattern size, and "Fade into page colour", with a live check of text contrast against 4.5:1.
- **Where the data goes** (settled in WP-10.65, 2026-11-16; no migration). The Mac ignores `collection_media`.
  - A styled header is a new `collection_media` row with role `cover`, holding the baked file. The page's `cover_media` points at it. Its provenance is the page-block prop `cover_fx: {source, spec}`, where `source` is `{kind:'item', id}`, `{kind:'media', id}` or `{kind:'asset', id, item_id}`. Restyling always starts from `source`, so effects never stack; any other cover change clears `cover_fx`. "Use as page header" records the version's own `source_asset_id`.
  - A page-owned background is also a `collection_media` row with role `cover`, named by a new backdrop kind `{kind:'media', value: <id>, mode, blur, fade, fx}`. `fade` (0–95) is also allowed on `image` backdrops. Moving off a `media` backdrop soft-deletes its row; Undo restores it.
  - Old builds drop the unknown kind or key on read and never write it back.
  - A later migration may add role `background` and `collection_media.edit_params`; only the role passed to `attachMedia` and where provenance is read from would change.

## Consequences
- **Product photos now leave for a third party** (fal.ai). They are sent as data, with storage turned off. Settings said so until 2026-12-01; the user then chose cut-outs on by default with no prompt and no text about it (C-20). The pasted key lives only in Supabase secrets and the git-ignored `supabase/functions/.env.local`.
- **Cost is bounded** by the daily cap, by job attempts and by cut-out reuse. The price per call is checked at build time from `X-Fal-Billable-Units`.
- **Cut-outs still need an open library tab.** A server claimer (the Python worker calling the same function) can come later.
- **Versions take storage.** Deleting an effect version keeps its bytes until the item is purged, because storage GC keeps any object an asset row names.
- **Mac.** It keeps showing today's picture until SaverCore learns `shown_asset_id` (a follow-up WP).

## Alternatives considered
- **FLUX for the cut-out.** Not possible: no FLUX endpoint returns alpha.
- **Cloudflare Workers AI (Bria RMBG 2.0, $0.018 an image).** Would mean a second vendor for FLUX edits.
- **Magnific.** Its cut-out endpoint is beta and its price unpublished.
- **Live effects (stored settings, drawn on view).** The user chose always-baked files.
- **A separate `asset_versions` table.** More invasive. It would only help if versions were renamed or edited after creation, which the "Remake" flow avoids.
- **Effects as WebGL shaders.** Results differ between graphics cards and are hard to test. Error diffusion and ASCII run step by step, which suits plain code better.

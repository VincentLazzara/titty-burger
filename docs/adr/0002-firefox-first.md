# ADR-0002 — Firefox only

Status: Accepted (the user: "firefox always", 2026-10-02; no Chrome, 2026-10-05)

## Context
The extension is a primary capture surface. The user uses Firefox and does not want a Chrome build.

## Decision
Build a Firefox-only MV3 extension with `strict_min_version` 140 (required by AMO's `data_collection_permissions` since 3 Nov 2025). Event page background, `sidebar_action` for the quick note, unlisted AMO signing, self-hosted `updates.json` on Cloudflare Pages, e2e tests with Puppeteer over WebDriver BiDi. Firefox APIs are used directly, with no cross-browser layer or polyfill. No Chrome or Safari build.

## Consequences
- Firefox ESR 128 is not supported.
- Playwright cannot load Firefox extensions, so the e2e harness uses Puppeteer.
- Firefox-only APIs (`sidebar_action`, blocking `webRequest`, MAIN-world scripts) can be used without fallbacks.

## Alternatives considered
- Chrome first: contradicts the user's direction.
- A cross-browser framework (for example WXT or Plasmo): not needed for one browser.

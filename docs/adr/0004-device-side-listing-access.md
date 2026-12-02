# ADR-0004 — Listing access only from the user's devices

Status: Proposed (engineering default, driven by site terms)

## Context
HiBid, LiveAuctioneers and Proxibid prohibit automated extraction in their terms. Proxibid detail pages sit behind a WAF. Amazon blocks scrapers. The product still needs captured listing details, periodic bid and time refresh, and reminders.

## Decision
No server fetches listing pages. The extension parses pages at capture and refreshes saved lots where a site allows a background fetch; the Mac app refreshes through a hidden WKWebView with its own per-account data store; the iPhone refreshes in the foreground. A server lease coordinates devices. A per-site capability table states what each runner can do. Machine values and user corrections are stored separately. Server-side refresh is documented as an opt-in and not built in v1.

## Consequences
- When every device is off or asleep, nothing refreshes; values and reminders say "as of <time>".
- The Mac runner has no Firefox session and works only on pages viewable without signing in.
- Proxibid: spike S5 loaded public lot pages in a hidden WKWebView (2026-10-05) and from the Firefox event page (2026-10-06) without a challenge, so all three runners refresh Proxibid, as for HiBid and LiveAuctioneers.
- The extension runner sends the user's first-party site cookies (S5), so a refresh request carries the user's site session when the user is signed in to that site in Firefox.
- Device-side periodic refresh is still automated access; cadence is bounded and limited to saved listings.

## Alternatives considered
- Server-side refresh (worker or Cloudflare Browser Rendering): conflicts with site terms and is blocked by WAFs.
- No refresh: fails SHOP-04.

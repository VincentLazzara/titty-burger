# ADR-0011 — Claude API through Edge Functions; tracked lots are not items

Status: Confirmed 2026-10-16 (user direction: spec Rev 06). Runtime and data-model choices are proposed defaults the user can change.

## Context
Spec Rev 06 adds an auction tracker, research reports, suggested attributes, a priority list, a wish list, an inventory and item chat. Before Rev 06 the spec and CI excluded every AI feature. The user loses items across carts and tabs, opens the same HiBid catalogs many times a week and buys on gut feeling when an auction closes. One Laughlin sale has 1,003 lots; several auctions a week are normal.

## Decision
- **Model provider:** the Claude API. `claude-haiku-5-5` tags lots and items; `claude-opus-5-5` writes research reports and chats.
- **Runtime:** three Supabase Edge Functions (`assistant-tag`, `assistant-research`, `assistant-chat`) with `verify_jwt = true`. The `ANTHROPIC_API_KEY` lives only in the function secrets. The functions forward the caller's JWT to PostgREST and never read the service role key, so every read and write is scoped by `auth.uid()` and goes through `app_private.apply_change`.
- **Listing access stays on the device (ADR-0004):** the Mac reads catalogs in its hidden WKWebView. Images for tagging are downloaded and downscaled on the device and sent as base64. The functions refuse http(s) image URLs on the listing deny list, and Claude's web search runs with `blocked_domains` for the listing sites.
- **AI output rules (TEST-22, Rev 06):** produced on the user's action or when a tracked auction is read; labeled as a suggestion or opinion; stored apart from observed and user values (`auction_lots.attributes`, `item_attributes`, `research_reports`, `chat_*`); never writes `item_tags`, `user_overrides`, listing prices or times.
- **Assistant writes:** a new actor `assistant` and a client RPC `assistant_apply` with its own field allow-list (non-device actors bypass `entity_spec`'s field lists). Its writes carry server versions.
- **Lots are not items:** a tracked auction's lots live in `auction_lots`. A lot becomes a normal auction item only when the user saves it. A catalog re-read is one GraphQL request per 100 lots instead of one page load per lot.
- **Cost guard:** every call is logged in `assistant_calls`; a monthly cap (20 USD by default) answers 402 `budget_exhausted`.

## Consequences
- Nothing reads catalogs while every Mac is off.
- A report whose Mac quit mid-stream must be re-run (a running report older than 10 min shows as failed).
- An assistant write wins over a user edit of the same field that was made before the write landed; `set_by = assistant` shows it and the user can set it back.
- Old clients (protocol 1) keep working and ignore the new entities.
- Claude spend is a new monthly cost (about $10–30 at the stated scale).

## Alternatives considered
- Claude on the home-box worker: no wall-clock limit, but research and chat would stop whenever the box is off.
- Claude called from the Mac: puts the API key on a device and leaves the iPhone without research.
- Lots as library items: floods the library, Inbox, search, thumbnails and the per-lot refresh engine.

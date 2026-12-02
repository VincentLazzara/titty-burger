// Listing sites stay device-side (ADR-0004, ADR-0011): the assistant functions refuse image URLs
// on them, and Claude's web search never fetches them.

import { isDeniedHost } from "../../fetch-url/policy.ts";

/** blocked_domains for every web_search tool (plain hostnames; subdomains are covered). */
export const BLOCKED_DOMAINS = [
  "hibid.com",
  "liveauctioneers.com",
  "proxibid.com",
  "bidsquare.com",
  "centralvaauctions.com",
  "bidwrangler.com",
  "enlistedauctions.com",
  "wattsara.com",
  "circlecauction.com",
  "greenvalleyauctionsandmoving.com",
  "amazon.com",
  "amazon.co.uk",
  "amazon.ca",
  "a.co",
  "amzn.to",
];

/** True for an http(s) URL on a listing site (the fetch-url deny list). */
export function isListingUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return isDeniedHost(url.hostname);
  } catch {
    return false;
  }
}

/** The web_search tool with the listing sites blocked. */
export function webSearchTool(maxUses: number) {
  return {
    type: "web_search_20260209",
    name: "web_search",
    max_uses: maxUses,
    blocked_domains: BLOCKED_DOMAINS,
  };
}

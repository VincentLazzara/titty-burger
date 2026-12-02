// The assistant's listing-site rules (ADR-0004, ADR-0011) against the shared fetch-policy cases
// (tools/fixtures/fetch-policy-cases.json): image URLs on a denied host are refused, and web search
// blocks every denied listing site, so a site added to one list cannot be missed in the other
// (WP-10.11: the BidWrangler houses).
import { assert } from "../assert.ts";
import fixture from "../../../../tools/fixtures/fetch-policy-cases.json" with {
  type: "json",
};
import { BLOCKED_DOMAINS, isListingUrl } from "./policy.ts";

const denied = fixture.url_cases.filter((c) => c.reason === "denied_host");

const blocked = (host: string) =>
  BLOCKED_DOMAINS.some((d) => host === d || host.endsWith("." + d));

Deno.test("isListingUrl refuses every denied host and nothing else", () => {
  for (const c of fixture.url_cases) {
    assert(
      isListingUrl(c.url) === (c.reason === "denied_host"),
      `${c.id}: ${c.url}`,
    );
  }
});

Deno.test("web search blocks every listing site the fetch policy denies", () => {
  for (const c of denied) {
    const host = new URL(c.url).hostname.toLowerCase().replace(/\.$/, "");
    // The fetch policy denies every amazon.<suffix> store by rule; web search names the stores
    // the user shops in.
    if (host.split(".").includes("amazon")) continue;
    assert(blocked(host), `${c.id}: ${host} is not in BLOCKED_DOMAINS`);
  }
  for (const d of ["amazon.com", "amazon.co.uk", "amazon.ca"]) {
    assert(BLOCKED_DOMAINS.includes(d), d);
  }
});

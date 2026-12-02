// vitest:fetch_policy (WP-10.11): listing sites are read only on the user's devices (ADR-0004), so
// every domain a site adapter reads must be refused by the server fetch policy. The shared cases
// (tools/fixtures/fetch-policy-cases.json) hold a deny case for each; the Edge Function, worker and
// web search tests check their own lists against the same cases.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bidwrangler } from './bidwrangler';
import { SITE_ADAPTERS } from './index';

interface UrlCase {
  id: string;
  url: string;
  expect: 'allow' | 'deny';
  reason?: string;
}

const fixture = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/fetch-policy-cases.json', import.meta.url), 'utf8'),
) as { url_cases: UrlCase[] };

const denied = fixture.url_cases
  .filter((c) => c.expect === 'deny' && c.reason === 'denied_host')
  .map((c) => new URL(c.url));

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

describe('server fetch policy cases', () => {
  it.each(SITE_ADAPTERS.flatMap((a) => a.domains.map((d) => [a.id, d] as const)))(
    '%s: %s has a deny case',
    (_, domain) => {
      expect(denied.some((u) => under(u.hostname.replace(/\.$/, ''), domain))).toBe(true);
    },
  );

  it('deny a lot page on each BidWrangler house', () => {
    for (const domain of bidwrangler.domains) {
      const lot = denied.find((u) => under(u.hostname, domain));
      expect(lot && bidwrangler.accepts?.(lot), domain).toBe(true);
    }
  });
});

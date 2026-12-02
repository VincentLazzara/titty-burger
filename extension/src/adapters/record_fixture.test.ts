import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { recordFixture, REDACTED, scrubHtml } from '../../../tools/record-fixture';

const TOOL = new URL('../../../tools/record-fixture.ts', import.meta.url);
const root = mkdtempSync(join(tmpdir(), 'saver-record-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const STATE = {
  lot: { id: 991, lotNumber: '12', lead: 'Oak chair', highBidderName: 'Pat Smith' },
  auction: { eventName: 'Fall sale', address: '1 Dock Rd, Springfield' },
  user: { firstName: 'Jane', lastName: 'Doe', id: 4242, isLoggedIn: true },
};
const PAGE = `<!doctype html><html><head>
<meta name="csrf-token" content="c5rf-s3cret">
<script type="application/ld+json">{"@type":"Product","name":"Oak chair"}</script>
<script id="hibid-state" type="application/json">${JSON.stringify(STATE)}</script>
<script>window.__data = {"viewer":{"email":"jane@mail.test","bidderNumber":77}};</script>
<script>track({"sessionToken":"abc123", "page": "lot"});</script>
</head><body>
<h1>Lot 12: Oak chair</h1><p>Signed in as Jane Doe (jane@mail.test)</p>
<form><input type="hidden" name="authenticity_token" value="tok-999"></form>
<a href="https://hibid.com/lot/991?sessionid=s-1&amp;ref=x">Lot</a>
<p>Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.c2lnbmF0dXJl</p>
</body></html>`;

const SECRETS = [
  'c5rf-s3cret',
  'Pat Smith',
  'Jane',
  '4242',
  'jane@mail.test',
  'abc123',
  'tok-999',
  's-1',
  'eyJhbGci',
  '"77"',
  ':77',
];

describe('tools/record-fixture.ts', () => {
  it('scrubs personal data and secrets from a page and keeps the listing values', () => {
    const report = {};
    const out = scrubHtml(PAGE, { redact: ['Jane Doe'], report });
    for (const s of SECRETS) expect(out, s).not.toContain(s);
    for (const kept of [
      'Oak chair',
      '"lotNumber":"12"',
      'Fall sale',
      '1 Dock Rd, Springfield',
      '"isLoggedIn":true',
      'ref=x',
    ])
      expect(out, kept).toContain(kept);
    expect(out).toContain(`"firstName":"${REDACTED}"`);
    expect(out).toContain(`name="authenticity_token" value="${REDACTED}"`);
    expect(Object.keys(report).length).toBeGreaterThan(5);
  });

  it('keeps JavaScript escapes before an email and reads escaped URL separators', () => {
    const report = {};
    const page =
      '<script>var a="\\u003Epackaging@liveauctioneers.com\\u003C";' +
      'var b="https://x.test/p?a=1\\u0026deviceId=d-77\\u0026vid=v-1";</script>' +
      '<a href="https://x.test/l?x=1&amp;sid=s-9&amp;video=keep&amp;mid=m-2&amp;auid=a-3">L</a>';
    const out = scrubHtml(page, { redact: [], report });
    expect(out).toContain('"\\u003Euser@example.invalid\\u003C"');
    expect(out).toContain(`a=1\\u0026deviceId=${REDACTED}\\u0026vid=${REDACTED}"`);
    expect(out).toContain(
      `x=1&amp;sid=${REDACTED}&amp;video=keep&amp;mid=${REDACTED}&amp;auid=${REDACTED}`,
    );
    for (const s of ['d-77', 'v-1', 's-9', 'm-2', 'a-3', '\\user']) expect(out, s).not.toContain(s);
  });

  it('writes page.html, the site JSON responses without headers, and a case.json draft', () => {
    const url = 'https://hibid.com/lot/991/oak-chair';
    const har = {
      log: {
        entries: [
          {
            request: { method: 'GET', url, headers: [{ name: 'Cookie', value: 'sid=s-1' }] },
            response: { status: 200, content: { mimeType: 'text/html', text: PAGE } },
          },
          {
            request: {
              method: 'POST',
              url: 'https://hibid.com/graphql',
              postData: {
                text: '{"operationName":"GetLotDetails","variables":{"lotId":991,"countAsView":false}}',
              },
            },
            response: {
              status: 200,
              content: {
                mimeType: 'application/json',
                encoding: 'base64',
                text: Buffer.from(
                  JSON.stringify({ data: { lot: STATE.lot, user: STATE.user } }),
                ).toString('base64'),
              },
            },
          },
          {
            request: { method: 'POST', url: 'https://analytics.example/collect' },
            response: {
              status: 200,
              content: { mimeType: 'application/json', text: '{"uid":"x"}' },
            },
          },
        ],
      },
    };
    const { dir } = recordFixture({
      adapter: 'hibid',
      caseName: 'timed_lot',
      url,
      har,
      timeZone: 'America/New_York',
      root,
    });
    const page = readFileSync(join(dir, 'page.html'), 'utf8');
    const responses = JSON.parse(readFileSync(join(dir, 'responses.json'), 'utf8'));
    const draft = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8'));
    expect(page).toContain('Lot 12: Oak chair');
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      method: 'POST',
      status: 200,
      request_body: {
        operationName: 'GetLotDetails',
        variables: { lotId: 991, countAsView: false },
      },
      body: {
        data: {
          lot: { id: 991, lotNumber: '12', highBidderName: REDACTED },
          user: { firstName: REDACTED, id: 0 },
        },
      },
    });
    expect(JSON.stringify(responses)).not.toMatch(/Cookie|s-1|Pat Smith/);
    expect(draft).toEqual({
      description: expect.any(String),
      url,
      time_zone: 'America/New_York',
      expected: null,
    });
    expect(() =>
      recordFixture({ adapter: 'hibid', caseName: 'timed_lot', url, har, root }),
    ).toThrow(/--force/);
  });

  it('runs under Node as a script', () => {
    const help = execFileSync(process.execPath, [TOOL.pathname, '--help'], { encoding: 'utf8' });
    expect(help).toMatch(/Usage: node tools\/record-fixture\.ts/);
  });
});

// Records a listing page as an adapter fixture (WP-3.1), in the layout of WP-2.13:
//   extension/src/adapters/fixtures/<adapter>/<case>/page.html, responses.json, case.json
//
// The input comes from your own browser session, never from automated requests to the site (05):
//   --html  the page as saved (File > Save Page As > "Web Page, HTML only") or the outerHTML
//           copied from the Inspector, which includes what the page's scripts added;
//   --har   a Network panel export (Save All As HAR) with the page and its JSON responses, for
//           example HiBid GraphQL. Without --html the page comes from the HAR.
// No header is kept (cookies and tokens live there). Emails, tokens, account ids and the values of
// signed-in user objects are replaced; --redact replaces more text, such as your name. Review the
// files before you commit them.
//
// Usage: node tools/record-fixture.ts --adapter hibid --case timed_lot --url <listing URL>
//          [--html page.html] [--har session.har] [--redact "Jane Doe"]... [--time-zone <IANA>] [--force]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const REDACTED = 'REDACTED';
const FIXTURES = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../extension/src/adapters/fixtures',
);

// A JavaScript escape (`\u003E`) before the address is kept, so the string stays valid.
const EMAIL = /(\\u[0-9A-F]{4})?[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const JWT = /\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g;
// URL parameters: separators as written in HTML (`&amp;`) and in JavaScript strings (`\u0026`);
// tracker visitor and device ids (`vid`, `mid`, `auid`, `deviceId`) by name.
const SECRET_PARAM =
  /((?:[?&]|&amp;|\\u0026)(?:[\w-]*(?:token|session|sid|auth|sig|signature|key|email|device|visitor)[\w-]*|vid|mid|auid|uid)=)[^&#"'\\\s<>]*/gi;
/** Keys whose value is a secret or identifies the user, wherever they appear. */
const SECRET_KEY =
  /token|secret|passw|csrf|xsrf|apikey|cookie|signature|authorization|bearer|^auth$|^session(?:id|key)?$|^sid$|e?mail(?:address)?$|(?:user|customer|bidder|buyer|account|member|visitor|device|person|profile|login|winner)(?:id|number|no|guid|uuid|name|paddle)$|paddle(?:number|no)?$|^ip(?:address)?$|phone(?:number)?$/;
/** Objects that describe the signed-in user: every value inside is replaced. */
const PERSON_KEY =
  /^(?:user|currentuser|loggedinuser|viewer|me|account|bidder|buyer|customer|member|profile|shippingaddress|billingaddress)$/;

export type ScrubReport = Record<string, number>;
type Scrub = { redact: string[]; report: ScrubReport };

const norm = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const count = (s: Scrub, rule: string, n = 1) => (s.report[rule] = (s.report[rule] ?? 0) + n);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Emails, tokens in text and URLs, and the --redact strings. */
export function scrubText(text: string, s: Scrub): string {
  let out = text;
  for (const r of s.redact.filter(Boolean)) {
    const re = new RegExp(escapeRegExp(r), 'gi');
    out = out.replace(re, () => {
      count(s, `redact "${r}"`);
      return REDACTED;
    });
  }
  out = out.replace(EMAIL, (_m, escape: string | undefined) => {
    count(s, 'email');
    return `${escape ?? ''}user@example.invalid`;
  });
  out = out.replace(JWT, () => {
    count(s, 'token');
    return REDACTED;
  });
  return out.replace(SECRET_PARAM, (_m, head: string) => {
    count(s, 'url parameter');
    return `${head}${REDACTED}`;
  });
}

/** A JSON value with secrets and signed-in user data replaced; types stay the same. */
export function scrubJson(value: unknown, s: Scrub, person = false): unknown {
  if (person && (typeof value === 'string' || typeof value === 'number')) {
    count(s, 'user object');
    return typeof value === 'string' ? REDACTED : 0;
  }
  if (typeof value === 'string') return scrubText(value, s);
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, s, person));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const key = norm(k);
      if (SECRET_KEY.test(key) && (typeof v === 'string' || typeof v === 'number')) {
        count(s, `key ${k}`);
        out[k] = typeof v === 'string' ? REDACTED : 0;
      } else out[k] = scrubJson(v, s, person || PERSON_KEY.test(key));
    }
    return out;
  }
  return value;
}

const SCRIPT = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi;
const ASSIGNED = /^(\s*(?:window\.)?[\w$.]+\s*=\s*)([[{][\s\S]*[\]}])(\s*;?\s*)$/;
const PAIR = /("([\w-]+)"\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)/g;
const FORM_TAG = /<(?:input|meta)\b[^>]*>/gi;

/** Inline state as JSON when it parses (application/json, ld+json, `window.__data = {…}`). */
function scrubScript(body: string, s: Scrub): string {
  const tryJson = (text: string) => {
    try {
      return JSON.stringify(scrubJson(JSON.parse(text), s));
    } catch {
      return null;
    }
  };
  if (body.trim()) {
    const whole = tryJson(body);
    if (whole !== null) return whole;
    const m = ASSIGNED.exec(body);
    const inner = m && tryJson(m[2]);
    if (m && inner !== null) return `${m[1]}${inner}${m[3]}`;
  }
  // Other scripts: secret "key": value pairs only.
  return body.replace(PAIR, (all, head: string, key: string, v: string) => {
    if (!SECRET_KEY.test(norm(key))) return all;
    count(s, `key ${key}`);
    return `${head}${v.startsWith('"') ? `"${REDACTED}"` : '0'}`;
  });
}

export function scrubHtml(html: string, s: Scrub): string {
  let out = html.replace(
    SCRIPT,
    (_all, open: string, body: string, close: string) => `${open}${scrubScript(body, s)}${close}`,
  );
  // Hidden form tokens and <meta name="csrf-token">.
  out = out.replace(FORM_TAG, (tag) => {
    const name = /\b(?:name|id|property)\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (!name || !SECRET_KEY.test(norm(name))) return tag;
    count(s, `field ${name}`);
    return tag.replace(/\b(value|content)\s*=\s*(["'])[^"']*\2/gi, `$1=$2${REDACTED}$2`);
  });
  return scrubText(out, s);
}

type HarEntry = {
  request: { method: string; url: string; postData?: { text?: string } };
  response: { status: number; content: { mimeType?: string; text?: string; encoding?: string } };
};

export type RecordedResponse = {
  method: string;
  url: string;
  status: number;
  request_body: unknown;
  body: unknown;
};

function bodyText(e: HarEntry): string {
  const c = e.response.content;
  if (!c.text) return '';
  return c.encoding === 'base64' ? Buffer.from(c.text, 'base64').toString('utf8') : c.text;
}

function site(host: string): string {
  return host.split('.').slice(-2).join('.');
}

function parsedOrText(text: string | undefined, s: Scrub): unknown {
  if (text === undefined || text === '') return null;
  try {
    return scrubJson(JSON.parse(text), s);
  } catch {
    return scrubText(text, s);
  }
}

/** The page HTML and the listing site's JSON responses from a HAR export. */
export function readHar(har: { log: { entries: HarEntry[] } }, url: string, s: Scrub) {
  const target = new URL(url);
  const sameSite = (u: string) => {
    try {
      return site(new URL(u).hostname) === site(target.hostname);
    } catch {
      return false;
    }
  };
  const bare = (u: string) => u.split('#')[0];
  const page = har.log.entries.find(
    (e) => bare(e.request.url) === bare(url) && /html/i.test(e.response.content.mimeType ?? ''),
  );
  const responses: RecordedResponse[] = har.log.entries
    .filter((e) => /json/i.test(e.response.content.mimeType ?? '') && sameSite(e.request.url))
    .map((e) => ({
      method: e.request.method,
      url: scrubText(e.request.url, s),
      status: e.response.status,
      request_body: parsedOrText(e.request.postData?.text, s),
      body: parsedOrText(bodyText(e), s),
    }));
  return { html: page ? bodyText(page) : null, responses };
}

export type RecordOptions = {
  adapter: string;
  caseName: string;
  url: string;
  html?: string;
  har?: { log: { entries: HarEntry[] } };
  redact?: string[];
  timeZone?: string;
  force?: boolean;
  root?: string;
};

/** Writes the fixture folder and returns its path and what was replaced. */
export function recordFixture(o: RecordOptions): { dir: string; report: ScrubReport } {
  if (!/^[a-z]+$/.test(o.adapter))
    throw new Error(`--adapter must be lower-case letters: ${o.adapter}`);
  if (!/^[a-z0-9_]+$/.test(o.caseName)) throw new Error(`--case must be snake_case: ${o.caseName}`);
  const s: Scrub = { redact: o.redact ?? [], report: {} };
  const url = scrubText(o.url, s);
  const fromHar = o.har ? readHar(o.har, o.url, s) : { html: null, responses: [] };
  const html = o.html ?? fromHar.html;
  if (html === null)
    throw new Error('No page HTML: pass --html, or a HAR that has the page itself');
  const dir = join(o.root ?? FIXTURES, o.adapter, o.caseName);
  if (existsSync(join(dir, 'page.html')) && !o.force)
    throw new Error(`${dir} exists; pass --force to replace the recording`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'page.html'), scrubHtml(html, s));
  if (fromHar.responses.length)
    writeFileSync(join(dir, 'responses.json'), `${JSON.stringify(fromHar.responses, null, 2)}\n`);
  const casePath = join(dir, 'case.json');
  if (!existsSync(casePath)) {
    const today = new Date().toISOString().slice(0, 10);
    const draft = {
      description: `Recorded ${today}. Describe the case and fill in expected.`,
      url,
      time_zone: o.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      expected: null,
    };
    writeFileSync(casePath, `${JSON.stringify(draft, null, 2)}\n`);
  }
  return { dir, report: s.report };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      adapter: { type: 'string' },
      case: { type: 'string' },
      url: { type: 'string' },
      html: { type: 'string' },
      har: { type: 'string' },
      redact: { type: 'string', multiple: true },
      'time-zone': { type: 'string' },
      force: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || !values.adapter || !values.case || !values.url) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n\nimport')[0]);
    process.exit(values.help ? 0 : 2);
  }
  const { dir, report } = recordFixture({
    adapter: values.adapter,
    caseName: values.case,
    url: values.url,
    html: values.html ? readFileSync(values.html, 'utf8') : undefined,
    har: values.har ? JSON.parse(readFileSync(values.har, 'utf8')) : undefined,
    redact: values.redact,
    timeZone: values['time-zone'],
    force: values.force,
  });
  console.log(`Wrote ${dir}`);
  for (const [rule, n] of Object.entries(report)) console.log(`  replaced ${n} × ${rule}`);
  console.log(
    'Search the files for your name, email, bidder number and address before you commit.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();

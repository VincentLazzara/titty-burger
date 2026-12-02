// A value's size as the server measures it (WP-10.16 review). 0024 limits `page_blocks.block_props`
// to octet_length(block_props::text) <= 65536, and Postgres prints jsonb differently from
// JSON.stringify: a space after every `:` and `,`, object keys in jsonb's order (shorter first,
// then bytewise; jsonb keeps one of a duplicated key), numbers as `numeric` prints them (never in
// exponent form) and text as UTF-8. Golden pairs from the local Postgres:
// tools/fixtures/jsonb-text-cases.json.

const utf8 = new TextEncoder();

/** jsonb's key order: shorter UTF-8 first, then bytewise. */
function compareKeys(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * A finite number as `numeric` prints it once parsed from JSON.stringify's form: the exact
 * decimal, digits as written, no exponent (1e+21 is 1000000000000000000000, 1.5e-7 is
 * 0.00000015).
 */
function numberText(n: number): string {
  const s = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, int, frac = '', exp] = m;
  const digits = int + frac;
  const point = int.length + Number(exp);
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + '0'.repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** What JSON.stringify leaves out of an object (and writes as null in an array). */
const skipped = (v: unknown) => v === undefined || typeof v === 'function' || typeof v === 'symbol';

function write(value: unknown, out: string[]): void {
  let v = value;
  if (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { toJSON?: unknown }).toJSON === 'function'
  ) {
    v = (v as { toJSON: () => unknown }).toJSON();
  }
  if (v === null || skipped(v)) {
    out.push('null');
  } else if (typeof v === 'number') {
    out.push(Number.isFinite(v) ? numberText(v) : 'null');
  } else if (typeof v === 'boolean') {
    out.push(v ? 'true' : 'false');
  } else if (typeof v === 'string') {
    // escape_json and JSON.stringify escape the same characters (", \, \b \f \n \r \t, the
    // other controls as \u00xx) and leave the rest as it is.
    out.push(JSON.stringify(v));
  } else if (typeof v === 'bigint') {
    out.push(v.toString());
  } else if (Array.isArray(v)) {
    out.push('[');
    v.forEach((x, i) => {
      if (i) out.push(', ');
      write(skipped(x) ? null : x, out);
    });
    out.push(']');
  } else {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => !skipped(x))
      .map(([k, x]) => ({ k, x, bytes: utf8.encode(k) }))
      .sort((a, b) => compareKeys(a.bytes, b.bytes));
    out.push('{');
    entries.forEach(({ k, x }, i) => {
      if (i) out.push(', ');
      out.push(JSON.stringify(k), ': ');
      write(x, out);
    });
    out.push('}');
  }
}

/** The value's jsonb text form: `value::jsonb::text` for the JSON the client sends. */
export function jsonbText(value: unknown): string {
  const out: string[] = [];
  write(value, out);
  return out.join('');
}

/**
 * octet_length of the value's jsonb text form, the size 0024 checks. Measured on every text edit
 * (a 64 KiB doc), so it does not build the text: jsonb's form is JSON.stringify's with a space
 * after every `:` and `,` between values (key order changes no length), so one pass over
 * JSON.stringify's output counts its UTF-8 bytes and those separators. A number in exponent form
 * (`numeric` prints its every digit), or a value JSON.stringify cannot write (a bigint), takes the
 * whole text form instead.
 */
export function jsonbBytes(value: unknown): number {
  let s: string | undefined;
  try {
    s = JSON.stringify(value) as string | undefined;
  } catch {
    s = undefined;
  }
  if (s === undefined) return utf8.encode(jsonbText(value)).length;
  let n = 0;
  let inString = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      n += 1;
      if (inString) {
        // An escape: the backslash and the character after it, both ASCII.
        if (c === 92) {
          n += 1;
          i += 1;
        } else if (c === 34) inString = false;
      } else if (c === 34) inString = true;
      else if (c === 58 || c === 44) n += 1;
      else if ((c === 101 || c === 69) && i > 0) {
        const p = s.charCodeAt(i - 1);
        if (p >= 48 && p <= 57) return utf8.encode(jsonbText(value)).length;
      }
    } else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // JSON.stringify escapes a lone surrogate, so a high one starts a pair: 4 bytes.
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

// Fractional index for `collections.sort_key` and `items.pin_key`, compared bytewise (`02`;
// SaverCore `SortKey`). Keys use the digits 0-9A-Za-z (ascending in ASCII), never end in "0", and
// are read as base-62 fractions, so there is always a key between two others.
// Cases: tools/fixtures/sort-key-cases.json.

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ZERO = DIGITS[0];

function valid(key: string, allowEmpty: boolean): boolean {
  if (key === '') return allowEmpty;
  for (const c of key) if (!DIGITS.includes(c)) return false;
  return key[key.length - 1] !== ZERO;
}

/** Bytewise order, as SQLite BINARY and Swift's lexicographicallyPrecedes on UTF-8 compare. */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Greenspan's midpoint over DIGITS: `a` may be empty (zero), `b` null means one. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while (n < b.length && (n < a.length ? a[n] : ZERO) === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(Math.min(n, a.length)), b.slice(n));
  }
  const digitA = a.length ? DIGITS.indexOf(a[0]) : 0;
  const digitB = b !== null && b.length ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS[Math.floor((digitA + digitB + 1) / 2)];
  if (b !== null && b.length > 1) return b[0];
  return DIGITS[digitA] + midpoint(a.slice(1), null);
}

/**
 * A key after `lower` and before `upper`; null means no bound on that side. A bound in another
 * format (or bounds out of order) gets `lower` plus one digit.
 */
export function between(lower: string | null, upper: string | null): string {
  const a = lower ?? '';
  if (valid(a, true) && (upper === null || (valid(upper, false) && a < upper))) {
    return midpoint(a, upper);
  }
  return a + DIGITS[DIGITS.length / 2];
}

/** `count` ascending keys after `lower`. */
export function sequence(lower: string | null, count: number): string[] {
  const keys: string[] = [];
  let previous = lower;
  for (let i = 0; i < count; i++) {
    const key = between(previous, null);
    keys.push(key);
    previous = key;
  }
  return keys;
}

/** `count` ascending keys spread evenly over the whole range, for renumbering long keys. */
export function spread(count: number): string[] {
  if (count <= 0) return [];
  const base = DIGITS.length;
  let width = 1;
  let span = base;
  while (span < (count + 1) * base) {
    width += 1;
    span *= base;
  }
  const out: string[] = [];
  for (let index = 1; index <= count; index++) {
    // BigInt: span reaches 62^width, past 2^53 for long lists.
    let value = (BigInt(index) * BigInt(span)) / BigInt(count + 1);
    const key: string[] = Array(width).fill(ZERO);
    for (let position = width - 1; position >= 0; position--) {
      key[position] = DIGITS[Number(value % BigInt(base))];
      value /= BigInt(base);
    }
    while (key.length && key[key.length - 1] === ZERO) key.pop();
    out.push(key.join(''));
  }
  return out;
}

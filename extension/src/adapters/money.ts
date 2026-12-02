import type { Money } from './listing';

export const CODES = new Set(
  (
    'USD EUR GBP CAD AUD NZD CHF JPY CNY HKD SGD SEK NOK DKK ISK PLN CZK HUF RON BGN TRY RUB UAH ' +
    'INR KRW BRL MXN ZAR ILS THB VND PHP IDR MYR TWD AED SAR'
  ).split(' '),
);

const SYMBOLS: Record<string, string> = {
  '€': 'EUR',
  '£': 'GBP',
  '₹': 'INR',
  '₩': 'KRW',
  '₽': 'RUB',
  '₺': 'TRY',
  '₪': 'ILS',
  '฿': 'THB',
  '₫': 'VND',
  '₱': 'PHP',
  '₴': 'UAH',
  zł: 'PLN',
  Kč: 'CZK',
  Ft: 'HUF',
};
const DOLLAR_PREFIX: Record<string, string> = {
  US: 'USD',
  USD: 'USD',
  C: 'CAD',
  CA: 'CAD',
  CAD: 'CAD',
  A: 'AUD',
  AU: 'AUD',
  AUD: 'AUD',
  NZ: 'NZD',
  HK: 'HKD',
  S: 'SGD',
  SG: 'SGD',
  R: 'BRL',
  MX: 'MXN',
  Mex: 'MXN',
  NT: 'TWD',
};
// Symbols that several currencies share. They resolve only through a currency the page states.
const SHARED: Record<string, string[]> = {
  $: ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN', 'TWD'],
  '¥': ['JPY', 'CNY'],
  kr: ['SEK', 'NOK', 'DKK', 'ISK'],
};

const NUMBER = String.raw`\d{1,3}(?:[,.'\u00a0\u202f ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const PREFIX = String.raw`(?:(US|USD|CAD?|AUD?|A|C|NZ|HK|SG|S|R|MX|Mex|NT)\s?\$|([$€£¥₹₩₽₺₪฿₫₱₴])|([A-Z]{3})(?=\s?\d))`;
const SUFFIX = String.raw`([A-Z]{3})(?![A-Za-z])|(€|£|zł|Kč|Ft|kr|₽|₺|₴|₫|₪)`;
const MONEY_RE = new RegExp(String.raw`^(?:${PREFIX})?\s?(${NUMBER})(?!\d)(?:\s?(?:${SUFFIX}))?`);

/** Parses "1,234.56", "1.234,56", "1 234" and "45" (a lone separator before 3 digits groups). */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/[\s'\u00a0\u202f]/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const dot = s.lastIndexOf('.');
  const comma = s.lastIndexOf(',');
  let decimal: string | null = null;
  if (dot >= 0 && comma >= 0) decimal = dot > comma ? '.' : ',';
  else if (dot >= 0 || comma >= 0) {
    const sep = dot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    const grouping = parts.length > 2 || (parts[1].length === 3 && parts[0] !== '0');
    decimal = grouping ? null : sep;
  }
  let intPart = s;
  let frac = '';
  if (decimal) {
    const i = s.lastIndexOf(decimal);
    intPart = s.slice(0, i);
    frac = s.slice(i + 1);
    if (!/^\d+$/.test(frac)) return null;
  }
  const groups = intPart.split(/[.,]/);
  if (groups.length > 1 && (groups[0].length > 3 || groups.slice(1).some((g) => g.length !== 3)))
    return null;
  const value = Number(groups.join('') + (frac ? `.${frac}` : ''));
  return Number.isFinite(value) ? value : null;
}

function resolveShared(symbol: string, hint: string | null): string | null {
  const family = SHARED[symbol];
  return family && hint && family.includes(hint) ? hint : null;
}

export type MoneyMatch = Money & { length: number; marked: boolean };

/**
 * Reads a money value at the start of `text`. `hint` is a currency the page states elsewhere;
 * it only resolves shared symbols ("$", "¥", "kr"). Unknown currency stays null.
 */
export function moneyAt(text: string, hint: string | null): MoneyMatch | null {
  const m = MONEY_RE.exec(text);
  if (!m) return null;
  const [all, dollarPrefix, symbol, codePrefix, num, codeSuffix, symbolSuffix] = m;
  if (codePrefix && !CODES.has(codePrefix)) return null;
  const amount = parseAmount(num);
  if (amount === null) return null;
  let currency: string | null = null;
  let marked = false;
  let length = all.length;
  if (dollarPrefix) [currency, marked] = [DOLLAR_PREFIX[dollarPrefix] ?? null, true];
  else if (symbol) [currency, marked] = [SYMBOLS[symbol] ?? resolveShared(symbol, hint), true];
  else if (codePrefix) [currency, marked] = [codePrefix, true];
  if (codeSuffix) {
    if (CODES.has(codeSuffix)) [currency, marked] = [codeSuffix, true];
    else length = all.length - codeSuffix.length;
  } else if (symbolSuffix && !marked) {
    [currency, marked] = [SYMBOLS[symbolSuffix] ?? resolveShared(symbolSuffix, hint), true];
  }
  return { amount, currency, length, marked };
}

/** Money from structured data: amount as number or string, currency as an ISO code. */
export function moneyFrom(
  amountRaw: unknown,
  currencyRaw: unknown,
  hint: string | null,
): Money | null {
  let amount: number | null = null;
  let currency = currencyCode(currencyRaw);
  if (typeof amountRaw === 'number')
    amount = Number.isFinite(amountRaw) && amountRaw >= 0 ? amountRaw : null;
  else if (typeof amountRaw === 'string') {
    const s = amountRaw.trim();
    const m = moneyAt(s, currency ?? hint);
    if (m && m.length >= s.length - 1) {
      amount = m.amount;
      currency ??= m.currency;
    }
  }
  return amount === null ? null : { amount, currency };
}

export function currencyCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : null;
}

/** A currency for shared symbols when the page names exactly one code of a shared family. */
export function sharedSymbolHint(codes: Iterable<string>): string | null {
  const found = new Set<string>();
  for (const c of codes) if (Object.values(SHARED).some((f) => f.includes(c))) found.add(c);
  return found.size === 1 ? [...found][0] : null;
}

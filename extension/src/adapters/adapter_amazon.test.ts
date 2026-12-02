// vitest:adapter_amazon (WP-4.7, TEST-08). Fixtures in fixtures/amazon/ were recorded on 2026-10-12
// in a hidden WKWebView (rendered DOM, open-page capture), then trimmed and scrubbed; see each
// case.json description. Amazon has no unattended check (05 capability table).

import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { asinFromUrl, captchaPage } from './amazon';
import { AdapterError, canRefresh, ids, match, parse, refresh, type Fetcher } from './index';
import type { ListingResult } from './listing';
import { validateListing } from './validate';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const FIXTURES = new URL('./fixtures/amazon/', import.meta.url);

type Case = {
  name: string;
  html: string;
  url: string;
  time_zone: string;
  now: string;
  expected?: ListingResult;
  expected_error?: { code: string; adapter: string };
};
const CASES: Case[] = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => ({
    ...JSON.parse(readFileSync(new URL(`${d.name}/case.json`, FIXTURES), 'utf8')),
    name: d.name,
    html: readFileSync(new URL(`${d.name}/page.html`, FIXTURES), 'utf8'),
  }));
const byName = (name: string) => CASES.find((c) => c.name === name)!;
const PAGES = CASES.filter((c) => c.expected);

const doc = (html: string, url: string) => new JSDOM(html, { url }).window.document;
const opts = (c: Case) => ({ now: new Date(c.now), timeZone: c.time_zone });

/** Every reported text, amount and image appears in the recorded page: nothing is invented. */
function assertFromPage(r: ListingResult, html: string): void {
  const text = (doc(html, 'https://www.amazon.com/').documentElement.textContent ?? '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const hay = `${html.replace(/\s+/g, ' ').toLowerCase()}\n${text}`;
  const has = (s: string) => expect(hay.includes(s.toLowerCase()), s).toBe(true);
  for (const s of [r.title, r.listing_id, r.shop]) if (s) has(s);
  r.category?.split(' > ').forEach(has);
  r.variant?.split(' / ').forEach((part) => part.split(': ').forEach(has));
  if (r.price) {
    const shown = r.price.amount.toFixed(2);
    expect(hay.includes(shown), shown).toBe(true);
  }
  r.images.forEach((u) => expect(html.includes(u), u).toBe(true));
}

describe('adapter_amazon: registry', () => {
  it('is registered for product pages of the Amazon stores', () => {
    expect(ids).toContain('amazon');
    for (const c of CASES) expect(match(c.url), c.name).toBe('amazon');
    for (const url of [
      'https://www.amazon.com/Amazon-vibrant-helpful-routines-Charcoal/dp/B09B8V1LZ3/ref=sr_1_1?k=x',
      'https://amazon.de/gp/product/B00NTCH52W',
      'https://www.amazon.co.jp/gp/aw/d/b00ntch52w',
      'https://smile.amazon.com/dp/0547928211',
    ])
      expect(match(url), url).toBe('amazon');
    expect(asinFromUrl(new URL('https://www.amazon.co.jp/gp/aw/d/b00ntch52w?th=1'))).toBe(
      'B00NTCH52W',
    );
  });

  it('leaves search, cart and other pages to the generic parser', () => {
    for (const url of [
      'https://www.amazon.com/',
      'https://www.amazon.com/s?k=echo+dot',
      'https://www.amazon.com/gp/cart/view.html',
      'https://www.amazon.com/dp/B09B8V1LZ',
      'https://www.amazon.com.evil.test/dp/B09B8V1LZ3',
      'https://notamazon.com/dp/B09B8V1LZ3',
    ])
      expect(match(url), url).toBeNull();
  });

  it('has no unattended check: 05 gives Amazon visits only', async () => {
    const c = byName('variant_color_size');
    expect(canRefresh(c.url)).toBe(false);
    const fetcher: Fetcher = vi.fn();
    await expect(refresh(c.url, fetcher)).rejects.toMatchObject({
      code: 'no_refresh',
      adapter: 'amazon',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('adapter_amazon: open page', () => {
  it.each(PAGES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const onFallback = vi.fn();
    const r = parse(doc(c.html, c.url), c.url, { ...opts(c), onFallback });
    expect(onFallback).not.toHaveBeenCalled();
    expect(r).toEqual(c.expected);
    expect(ajv(r), JSON.stringify(ajv.errors)).toBe(true);
    expect(validateListing(r)).toEqual([]);
    assertFromPage(r, c.html);
  });

  it('product: price of the open offer, not the list price or the used offer', () => {
    const r = byName('book_new_and_used').expected!;
    expect(r.price).toEqual({ amount: 18.81, currency: 'USD' });
    expect(r.shop).toBe('Libup Books!');
    expect(r.category).toBe(
      'Books > Science Fiction & Fantasy > Fantasy > Paranormal & Urban > Paranormal',
    );
  });

  it('variant: the selected twister values with their labels', () => {
    expect(byName('variant_color_size').expected!.variant).toBe(
      'Color: Charcoal / Size: Pack of 1 / Configuration: Device only',
    );
    expect(byName('uk_store_usd_display').expected!.variant).toBe(
      'Size Name: 20-Pack / Style Name: AA',
    );
  });

  it('missing price: an unavailable product is saved with the price marked unknown', () => {
    const r = byName('unavailable_no_price').expected!;
    expect(r.price).toBeNull();
    expect(r.missing).toContain('price');
    expect(r.listing_id).toBe('B07FZ8S74R');
    expect(r.title).toBeTruthy();
  });

  it('category from the breadcrumbs; none on the page means unknown', () => {
    expect(byName('uk_store_usd_display').expected!.category).toBe(
      'Electronics & Photo > Household Batteries, Chargers & Accessories > Disposable Batteries',
    );
    expect(byName('variant_color_size').expected!.missing).toContain('category');
  });

  it('keeps the currency the page shows, not the store currency', () => {
    expect(byName('uk_store_usd_display').expected!.price).toEqual({
      amount: 8.37,
      currency: 'USD',
    });
  });

  it('reads a store price with a comma decimal and a suffix symbol', () => {
    const c = byName('variant_color_size');
    const de = c.html.replace(
      /<span class="a-price-symbol">\$<\/span><span class="a-price-whole">79<span class="a-price-decimal">\.<\/span><\/span><span class="a-price-fraction">99<\/span>/g,
      '<span class="a-price-whole">79<span class="a-price-decimal">,</span></span><span class="a-price-fraction">99</span><span class="a-price-symbol">€</span>',
    );
    expect(de).not.toBe(c.html);
    const url = 'https://www.amazon.de/dp/B09B8V1LZ3';
    const r = parse(doc(de.replace(/\$79\.99/g, ''), url), url);
    expect(r.price).toEqual({ amount: 79.99, currency: 'EUR' });
  });

  it('never takes a price range as the price', () => {
    const url = 'https://www.amazon.com/dp/B0000TEST1';
    const html = `<html><body><div id="dp"><span id="productTitle">Clog</span>
      <div id="corePriceDisplay_desktop_feature_div"><span class="a-price-range">
      <span class="a-price"><span class="a-offscreen">$29.99</span></span> -
      <span class="a-price"><span class="a-offscreen">$59.99</span></span></span></div></div></body></html>`;
    const r = parse(doc(html, url), url);
    expect(r.price).toBeNull();
    expect(r.missing).toContain('price');
  });

  it('after a variant change, shows the landing image, not the first variant gallery', () => {
    const c = byName('variant_color_size');
    const other = 'https://m.media-amazon.com/images/I/71OtherColr._AC_SL1500_.jpg';
    const page = doc(c.html, c.url);
    const landing = page.getElementById('landingImage')!;
    landing.setAttribute('data-old-hires', other);
    const r = parse(page, c.url, opts(c));
    expect(r.images).toEqual([other]);
  });

  it('reads the classic twister when the inline one is absent', () => {
    const url = 'https://www.amazon.com/dp/B0000TEST2';
    const html = `<html><body><div id="dp"><span id="productTitle">Shirt</span><div id="twister">
      <div id="variation_color_name"><label class="a-form-label">Color:</label>
      <span class="selection">Navy</span></div>
      <div id="variation_size_name"><label class="a-form-label">Size:</label>
      <span class="selection">Large</span></div></div></div></body></html>`;
    expect(parse(doc(html, url), url).variant).toBe('Color: Navy / Size: Large');
  });
});

describe('adapter_amazon: robot check', () => {
  const c = byName('challenge_captcha_synthetic');

  it('capture throws challenge and never falls back to an empty generic listing', () => {
    const onFallback = vi.fn();
    let error: unknown;
    try {
      parse(doc(c.html, c.url), c.url, { ...opts(c), onFallback });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).toJSON()).toMatchObject(c.expected_error!);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('does not take a product page for a robot check', () => {
    for (const p of PAGES) expect(captchaPage(doc(p.html, p.url)), p.name).toBe(false);
  });
});

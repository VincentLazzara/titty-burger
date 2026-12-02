// The auction house of a lot, in the house's brand color (user 2026-11-07). BidWrangler pages state
// the color and the extension saves it (`auction_details.house_color`); lots saved before that, from
// the houses below, take it from this table. Any other house gets a steady color from its name.
import type { Row } from '@saver/extension/sync/merge';

export interface House {
  name: string;
  color: string;
  /** Text color on `color`. */
  ink: string;
}

/** BidWrangler houses by domain: name and `branding_v2.primary`, read 2026-11-07. */
const KNOWN: Record<string, { name: string; color: string }> = {
  'enlistedauctions.com': { name: 'Enlisted Auctions', color: '#be1e2e' },
  'wattsara.com': { name: 'Watts Auctions Realty Appraisals', color: '#c1262e' },
  'circlecauction.com': { name: 'Circle C Auction Company', color: '#f12536' },
  'greenvalleyauctionsandmoving.com': { name: 'Green Valley Auctions', color: '#0b584f' },
  'markcraigauctions.bidwrangler.com': { name: 'Mark W. Craig Auctions', color: '#000080' },
};

const FALLBACK = ['#2f5d8a', '#8a3b2f', '#3f7a4a', '#6b4c8a', '#9a6a1f', '#2f7a7a', '#7a2f5d'];

function known(url: unknown): { name: string; color: string } | null {
  if (typeof url !== 'string') return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [domain, house] of Object.entries(KNOWN))
    if (host === domain || host.endsWith(`.${domain}`)) return house;
  return null;
}

function steadyColor(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  return FALLBACK[(h >>> 0) % FALLBACK.length];
}

const HEX = /^#[0-9a-f]{6}$/;

/** Dark text on a light color, white text on the rest. */
export function inkOn(color: string): string {
  const lin = (i: number) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  return l > 0.45 ? '#111111' : '#ffffff';
}

export function houseOf(item: Row, auction: Row | undefined): House | null {
  const table = known(item.source_url);
  const name = (typeof auction?.house === 'string' && auction.house.trim()) || table?.name;
  if (!name) return null;
  const saved = typeof auction?.house_color === 'string' ? auction.house_color.toLowerCase() : '';
  const color = HEX.test(saved) ? saved : (table?.color ?? steadyColor(name));
  return { name, color, ink: inkOn(color) };
}

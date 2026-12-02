// vitest:house_badge (user 2026-11-07): an auction card names its house in the house's brand color.
import { describe, expect, it } from 'vitest';
import { houseOf, inkOn } from './house';

const lot = (source_url: string) => ({ id: 'i', type: 'auction', source_url });

describe('house badge', () => {
  it('uses the saved house and color', () => {
    expect(
      houseOf(lot('https://bid.enlistedauctions.com/ui/auctions/1/2'), {
        id: 'i',
        house: 'Enlisted Auctions',
        house_color: '#be1e2e',
      }),
    ).toEqual({ name: 'Enlisted Auctions', color: '#be1e2e', ink: '#ffffff' });
  });

  it('knows the BidWrangler houses saved before the color was recorded', () => {
    expect(houseOf(lot('https://bid.wattsara.com/ui/auctions/171964/26751467'), undefined)).toEqual(
      {
        name: 'Watts Auctions Realty Appraisals',
        color: '#c1262e',
        ink: '#ffffff',
      },
    );
    expect(
      houseOf(lot('https://markcraigauctions.bidwrangler.com/ui/auctions/1/2'), { id: 'i' })?.color,
    ).toBe('#000080');
  });

  it('gives any other house a steady color of its own', () => {
    const a = houseOf(lot('https://hibid.com/lot/1'), { id: 'i', house: 'B & H Auction' });
    const b = houseOf(lot('https://hibid.com/lot/2'), { id: 'j', house: 'B & H Auction' });
    expect(a?.name).toBe('B & H Auction');
    expect(a?.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(a).toEqual(b);
  });

  it('has no badge without a house', () => {
    expect(houseOf(lot('https://example.com/x'), { id: 'i' })).toBeNull();
  });

  it('picks dark ink on light colors', () => {
    expect(inkOn('#ebebeb')).toBe('#111111');
    expect(inkOn('#000080')).toBe('#ffffff');
    expect(inkOn('#f12536')).toBe('#ffffff');
  });
});

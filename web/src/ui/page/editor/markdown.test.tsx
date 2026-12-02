// vitest:page_text (WP-10.15, ADR-0013 §3 "Markdown shortcuts"): what typing a Markdown marker at
// the start of a text block turns it into (what a paste becomes: paste.test.ts).
import { describe, expect, it } from 'vitest';
import { shortcutFor } from './markdown';

describe('Markdown shortcuts', () => {
  it('turns heading markers into the text styles, as Craft does', () => {
    expect(shortcutFor('# ')).toEqual({ kind: 'style', style: 'title' });
    expect(shortcutFor('## ')).toEqual({ kind: 'style', style: 'subtitle' });
    expect(shortcutFor('### ')).toEqual({ kind: 'style', style: 'heading' });
    expect(shortcutFor('#### ')).toEqual({ kind: 'style', style: 'strong' });
    expect(shortcutFor('##### ')).toBeNull();
  });

  it('turns list, to-do, quote and callout markers into their styles', () => {
    for (const m of ['- ', '* ', '+ ', '• ']) {
      expect(shortcutFor(m)).toEqual({ kind: 'style', style: 'bullet' });
    }
    expect(shortcutFor('1. ')).toEqual({ kind: 'style', style: 'number' });
    expect(shortcutFor('12) ')).toEqual({ kind: 'style', style: 'number' });
    expect(shortcutFor('[] ')).toEqual({ kind: 'style', style: 'todo', checked: false });
    expect(shortcutFor('[ ] ')).toEqual({ kind: 'style', style: 'todo', checked: false });
    expect(shortcutFor('[x] ')).toEqual({ kind: 'style', style: 'todo', checked: true });
    expect(shortcutFor('> ')).toEqual({ kind: 'style', style: 'quote' });
    expect(shortcutFor('! ')).toEqual({ kind: 'style', style: 'callout' });
  });

  it('makes a divider of three dashes, stars or underscores', () => {
    expect(shortcutFor('---')).toEqual({ kind: 'divider' });
    expect(shortcutFor('***')).toEqual({ kind: 'divider' });
    expect(shortcutFor('___')).toEqual({ kind: 'divider' });
    expect(shortcutFor('--')).toBeNull();
  });

  it('only fires on a marker at the very start of the block', () => {
    expect(shortcutFor('a # ')).toBeNull();
    expect(shortcutFor('#')).toBeNull();
    expect(shortcutFor(' - ')).toBeNull();
    expect(shortcutFor('-a ')).toBeNull();
    expect(shortcutFor('')).toBeNull();
  });
});

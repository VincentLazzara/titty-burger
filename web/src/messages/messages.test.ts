// Every catalog key the UI names exists (WP-10.3: no literal UI strings, and no missing ones).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '@/core/scope';
import { COLOR_BUCKETS } from '@/core/colors';
import { EFFECTS, INKS } from '@/core/effects/registry';
import { CARD_STYLES, FONTS, PRESETS, THEMES, TIMELINE_UNITS, VIEWS } from '@/prefs/prefs';
import en from './en.json';
import { hasMessage, t } from './t';

const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('catalog', () => {
  it('has every key the UI uses', () => {
    const missing: string[] = [];
    for (const file of files(join(SRC, 'ui'))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)) {
        if (!hasMessage(m[1])) missing.push(`${m[1]} (${file.slice(SRC.length)})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('has every key of the families the UI builds', () => {
    const families: [string, readonly string[]][] = [
      ['category', CATEGORIES],
      ['color', COLOR_BUCKETS],
      ['view', VIEWS],
      ['settings.theme', THEMES],
      ['settings.font', FONTS],
      ['settings.cards', CARD_STYLES],
      ['settings.preset', PRESETS],
      ['timeline', TIMELINE_UNITS],
      ['type', ['image', 'snip', 'bookmark', 'link', 'note', 'text', 'file', 'product', 'auction', 'article', 'video']],
      ['capturedBy', ['extension', 'mac', 'ios', 'share', 'import', 'web']],
      ['content', ['missing', 'arriving', 'not_downloaded', 'complete_here']],
      ['chip', ['text', 'exclude', 'type', 'tag', 'site', 'color', 'date']],
      ['search.coverage', ['browser', 'browser_and_server', 'offline', 'server_unavailable']],
      ['scope', ['inbox', 'all', 'favorites', 'trash', 'later', 'auctions', 'plan']],
      ['empty', ['inbox', 'all', 'favorites', 'category', 'collection', 'tag', 'trash', 'later', 'search']],
      ['reading', ['link_saved', 'preparing', 'failed', 'unsupported']],
      ['reader', ['failed', 'unsupported']],
      ['transcript', ['queued', 'preparing', 'failed', 'unsupported']],
      ['organize.error', ['empty_name', 'empty_tag', 'no_such_collection', 'nesting_cycle', 'nesting_too_deep', 'same_collection', 'invalid_rule']],
      ['attention.kind', ['target_deleted', 'forbidden_reference', 'forbidden_field', 'invalid', 'purged', 'asset_failed']],
      ['listing.kind', ['price', 'bid', 'estimate']],
      ['listing.source', ['own_refresh', 'visit', 'external']],
      ['research.status', ['running', 'done', 'failed']],
      ['auctions.state', ['open', 'closed', 'archived']],
      ['auctions.lotStatus', ['open', 'closing', 'closed', 'removed', 'unknown']],
      ['date', ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'past_7_days']],
      ['settings.importError', ['not_json', 'not_preferences']],
      ['', ['statusNeedsAttention', 'statusWaiting', 'statusSyncing', 'statusSavedHere', 'statusSynced', 'statusAvailableOffline']],
    ];
    const missing = families.flatMap(([prefix, values]) =>
      values.map((v) => (prefix ? `${prefix}.${v}` : v)).filter((k) => !hasMessage(k)),
    );
    expect(missing).toEqual([]);
  });

  it('names every effect, preset, control, option and ink the editor builds (WP-10.64)', () => {
    const keys: string[] = INKS.map((i) => `effects.ink.${i.id}`);
    for (const e of EFFECTS) {
      keys.push(`effects.name.${e.id}`, ...e.presets.map((p) => `effects.preset.${e.id}.${p.id}`));
      for (const c of e.controls) {
        // A control is named for its effect when the mockup does, else by its key.
        if (!hasMessage(`effects.control.${e.id}.${c.key}`)) keys.push(`effects.control.${c.key}`);
        if (c.kind === 'choice') {
          keys.push(...c.options.map((o) => `effects.option.${e.id}.${c.key}.${o}`));
        }
      }
    }
    expect(keys.filter((k) => !hasMessage(k))).toEqual([]);
  });

  it('throws on a missing key in tests, so no raw key reaches the screen unseen (G1)', () => {
    // G1: a purged item's overlay showed "type.undefined". Out of tests t() still returns the key.
    expect(() => t('type.undefined')).toThrow(/missing message type\.undefined/);
    expect(() => t('organize.noSuchPlural', { count: 2 })).toThrow(/missing message/);
    expect(t('organize.trashed', { count: 2 })).toBe('Moved 2 items to Trash');
    expect(hasMessage('type.undefined')).toBe(false);
  });

  it('fills placeholders and plurals', () => {
    expect(t('sync.last', { when: '2 minutes ago' })).toBe('Synced 2 minutes ago');
    expect(t('organize.trashed', { count: 1 })).toBe('Moved 1 item to Trash');
    expect(t('organize.trashed', { count: 3 })).toBe('Moved 3 items to Trash');
  });

  it('says nothing the spec excludes (TEST-22)', () => {
    const text = Object.values(en as Record<string, string>).join('\n').toLowerCase();
    for (const term of ['pinterest', 'ask your library', 'semantic']) expect(text).not.toContain(term);
  });
});

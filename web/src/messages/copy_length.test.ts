// vitest:copy_length (WP-10.79, x1-kit; the user, 2026-12-01: "Utilize less text, more tooltips on
// hover, with 1 sentence max. Ideally a few words."). Every catalog string is one sentence at most.
// A tooltip is a few words with no full stop, a toast one short line, and any other line ten words
// at most: what explains the product goes, and what the user needs on the way goes into a Tip.
//
// Three lists hold the exceptions, and none can grow silently:
// - NOT_UI: keys that are never shown as UI copy; a pattern that matches no key fails.
// - ALLOW: keys that may break a rule, each with its reason; one that no longer does fails.
// - copy_pending.json: keys a round 3 package cuts together with their renderer, by package. They
//   are exempt until then. An entry whose key is gone fails, and the list never grows past its
//   ceiling.
import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles } from '@/lib/audit_files';
import { LINE_WORDS, sentences, TIP_WORDS, TOAST_WORDS, words } from './copy_rules';
import pendingByPackage from './copy_pending.json';
import en from './en.json';

/** copy_pending.json when x1-kit made it; it only shrinks, so this only goes down. */
const PENDING_CEILING = 69;

const catalog: Record<string, string> = en;

/** Keys that are not UI copy, so no length rule applies. */
const NOT_UI: [RegExp, string][] = [
  [/^report\.md\./, 'Markdown written into a bug note for agents (data/report.ts)'],
  [/^page\.slash\.keywords\./, "the slash menu's search terms, never shown"],
  [/^iconPicker\.(glyph|emoji)\./, 'icon and emoji search names'],
];

/** Exceptions, each with why. A key here must still break a rule (the stale test checks). */
const ALLOW: Record<string, string> = {
  'page.drag.instructions':
    "dnd-kit's screen-reader instructions: never shown, and a screen reader needs the whole gesture",
  'stack.moveHint': 'sr-only instructions in the stack sheet, for the same reason',
  'gate.line': "the Salty Spitoon bouncer's line is the joke (SaltySpitoon.tsx)",
};

const pending: Record<string, Record<string, string>> = pendingByPackage;
const pendingKeys = new Set(Object.values(pending).flatMap((entries) => Object.keys(entries)));

type Catalog = Record<string, string>;

/** A key, or its plural variants when the code passes a count. */
const variants = (key: string, cat: Catalog) =>
  key in cat
    ? [key]
    : Object.keys(cat).filter(
        (k) => k.startsWith(`${key}.`) && /\.(zero|one|two|few|many|other)$/.test(k),
      );

/** The t('…') keys in a stretch of source, with their plural variants. */
function keysIn(src: string, cat: Catalog): string[] {
  return [...src.matchAll(/\bt\(\s*['"]([\w.]+)['"]/g)].flatMap((m) => variants(m[1], cat));
}

/** The source of a call from `start`, to its balancing bracket. */
function balanced(src: string, start: number, open: string, close: string): string {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close && --depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/** A JSX opening tag from `start` to its closing `>`, past braces and strings. */
function tagAt(src: string, start: number): string {
  let depth = 0;
  let quote = '';
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/** Components that hand their own `label` to `<Tip label={label}>`: a dock tile, a bar button. */
function tipWrappersIn(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/<Tip\b[^>]*?\blabel=\{label\}/g)) {
    const before = src.slice(0, m.index);
    const fns = [...before.matchAll(/\b(?:function\s+([A-Z]\w*)\s*\(|const\s+([A-Z]\w*)\s*=)/g)];
    const last = fns.at(-1);
    if (last) out.push(last[1] ?? last[2]);
  }
  return out;
}

/**
 * Keys a `<Tip label={…}>` names, or the `label={…}` of a component that hands it to Tip. A label
 * held in a variable is not seen: Tip warns in dev for one over four words.
 */
function tipKeysIn(src: string, wrappers: Iterable<string>, cat: Catalog): string[] {
  const out: string[] = [];
  for (const name of ['Tip', ...wrappers]) {
    for (const m of src.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
      const tag = tagAt(src, m.index);
      const at = tag.search(/\slabel=\{/);
      if (at >= 0) out.push(...keysIn(balanced(tag, tag.indexOf('{', at), '{', '}'), cat));
    }
  }
  return out;
}

/** Keys in a notify(…), toast(…), act(notify, …), offerUndo(…) or offerPageUndo(…) call. */
function toastKeysIn(src: string, cat: Catalog): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\b(?:notify|toast|act|offerUndo|offerPageUndo)\(/g)) {
    if (m[0].startsWith('act') && !/^act\(\s*notify\b/.test(src.slice(m.index))) continue;
    const at = m.index + m[0].length - 1;
    out.push(...keysIn(balanced(src, at, '(', ')'), cat));
  }
  return out;
}

const sources = sourceFiles(['.ts', '.tsx'])
  .filter((path) => path.startsWith('ui/'))
  .map((path) => readSource(path));
const wrappers = new Set(sources.flatMap(tipWrappersIn));

/** Every key that shows as a tooltip: the Tip labels in web/src/ui, and every `.tip` key. */
function tipKeys(): Set<string> {
  const keys = new Set(Object.keys(catalog).filter((k) => /\.tip$/.test(k)));
  for (const src of sources) for (const k of tipKeysIn(src, wrappers, catalog)) keys.add(k);
  return keys;
}

/** Every key a toast shows. */
function toastKeys(): Set<string> {
  return new Set(sources.flatMap((src) => toastKeysIn(src, catalog)));
}

const ui = Object.keys(catalog).filter(
  (k) => !NOT_UI.some(([r]) => r.test(k)) && !(k in ALLOW) && !pendingKeys.has(k),
);
const uiSet = new Set(ui);
const say = (k: string) => `${k}: ${catalog[k]}`;

describe('copy length', () => {
  it('finds the keys of tips and toasts in source, and counts words and sentences', () => {
    const cat: Catalog = {
      'a.fold': 'Fold',
      'a.on': 'On',
      'a.off': 'Off',
      'a.used': 'Used everywhere',
      'a.saved.one': '{count} saved',
      'a.saved.other': '{count} saved',
      'a.gone.one': 'Deleted {count}',
      'a.gone.other': 'Deleted {count}',
      'a.wrapped': 'Wrapped',
      'a.moved': 'Moved',
    };
    const src = [
      `<Tip label={t('a.fold')} side="right">`,
      `<Tip side="top" label={on ? t('a.off') : t('a.on')}>`,
      `<Tip label={label}>`,
      `<TipProvider label={t('a.used')}>`,
      `notify(t('a.used'));`,
      `pushToast(list, t('a.fold'))`,
      `notify({ message: t('a.saved', { count: 2, name }), action })`,
      `act(notify, () => organize.purge(ids), t('a.gone', { count: 1 }))`,
      `act(other, t('a.fold'))`,
      `offerUndo(app.notify, { message: t('a.moved'), undo: () => back() })`,
      `function BarButton({ label }: { label: string }) {`,
      `  return <Tip label={label} side="top"><button /></Tip>;`,
      `}`,
      `<BarButton onPress={() => go(n > 1)} label={t('a.wrapped')} />`,
    ].join('\n');
    expect(tipWrappersIn(src)).toEqual(['BarButton']);
    expect(tipKeysIn(src, ['BarButton'], cat)).toEqual(['a.fold', 'a.off', 'a.on', 'a.wrapped']);
    expect(toastKeysIn(src, cat)).toEqual([
      'a.used',
      'a.saved.one',
      'a.saved.other',
      'a.gone.one',
      'a.gone.other',
      'a.moved',
    ]);
    // The real tree has wrappers, and their labels count as tips.
    expect(wrappers.size).toBeGreaterThan(5);
    expect(words('24 h, 1 h, 10 min before')).toBe(4);
    expect(words('Saved {count} items to {name}')).toBe(3);
    expect(sentences('No rule found. Add conditions by hand.')).toBe(2);
    expect(sentences('Making a clean copy…')).toBe(1);
  });

  it('says everything in one sentence at most', () => {
    expect(ui.filter((k) => sentences(catalog[k]) > 1).map(say)).toEqual([]);
  });

  it(`keeps tooltips to ${TIP_WORDS} words, with no full stop`, () => {
    const tips = tipKeys();
    expect(
      [...tips]
        .filter((k) => uiSet.has(k))
        .filter((k) => words(catalog[k]) > TIP_WORDS || /[^.]\.$/.test(catalog[k]))
        .map(say),
    ).toEqual([]);
  });

  it(`keeps toasts to ${TOAST_WORDS} words`, () => {
    const toasts = toastKeys();
    expect(
      [...toasts].filter((k) => uiSet.has(k) && words(catalog[k]) > TOAST_WORDS).map(say),
    ).toEqual([]);
  });

  it(`keeps every other line to ${LINE_WORDS} words`, () => {
    expect(ui.filter((k) => words(catalog[k]) > LINE_WORDS).map(say)).toEqual([]);
  });

  it('has no stale exceptions', () => {
    const breaks = (k: string) => sentences(catalog[k]) > 1 || words(catalog[k]) > LINE_WORDS;
    expect(Object.keys(ALLOW).filter((k) => !(k in catalog) || !breaks(k))).toEqual([]);
    expect(
      NOT_UI.filter(([r]) => !Object.keys(catalog).some((k) => r.test(k))).map(([r]) => `${r}`),
    ).toEqual([]);
    expect(Object.values(ALLOW).filter((why) => why.trim().length < 10)).toEqual([]);
  });

  it('has no stale pending cuts, and the list only shrinks', () => {
    const entries = Object.entries(pending).flatMap(([pkg, keys]) =>
      Object.entries(keys).map(([key, why]) => ({ pkg, key, why })),
    );
    // A package that cut a key with its renderer removes the entry in the same change.
    expect(entries.filter((e) => !(e.key in catalog)).map((e) => `${e.pkg}: ${e.key}`)).toEqual([]);
    expect(entries.filter((e) => e.key in ALLOW).map((e) => e.key)).toEqual([]);
    expect(entries.filter((e) => e.why.trim().length < 4).map((e) => e.key)).toEqual([]);
    expect(Object.keys(pending).filter((p) => !/^[a-z]\d-[a-z]+$/.test(p))).toEqual([]);
    expect(entries.length).toBeLessThanOrEqual(PENDING_CEILING);
  });
});

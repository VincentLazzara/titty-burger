// The web library's string catalog (agent brief: no literal UI strings in code). Keys live in
// en.json; `{name}` is replaced by vars.name; a key with ".one"/".other" variants is plural on
// vars.count.
import en from './en.json';

export type MessageKey = keyof typeof en | (string & {});
const catalog: Record<string, string> = en;
const plural = new Intl.PluralRules('en');

export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  let text = catalog[key];
  if (text === undefined && typeof vars.count === 'number') {
    text = catalog[`${key}.${plural.select(vars.count)}`] ?? catalog[`${key}.other`];
  }
  if (text === undefined) {
    // G1 (2026-12-01): a raw key reached the screen ("type.undefined"). Tests fail on it; the app
    // still shows the key rather than break.
    if (import.meta.env?.MODE === 'test') throw new Error(`missing message ${key}`);
    if (import.meta.env?.DEV) console.warn(`missing message ${key}`);
    return key;
  }
  return text.replace(/\{(\w+)\}/g, (_, name: string) =>
    vars[name] === undefined ? `{${name}}` : String(vars[name]),
  );
}

export function hasMessage(key: string): boolean {
  return key in catalog || `${key}.other` in catalog;
}

// A smart space's rule in words (the design review, SR 26, 30, 31): the editor's own labels, so
// the summary the page's Smart pill shows and the "Suggested:" line under the sentence say what
// the chips say ("Image or Snip · Saved in the last 7 days"), never the model's wording ("Type
// image or snip") for a field the editor calls Kind. Rendered here from the rule; the assistant's
// summary is not shown.
import type { Condition, SmartRule } from '@/core/smart_rule';
import { t } from '@/messages/t';

/** The label the editor gives a kind or a type value. */
export function valueLabel(field: 'kind' | 'type', value: string): string {
  return t(field === 'kind' ? `smart.kind.${value}` : `type.${value}`);
}

/** "A", "A or B", "A, B or C". */
export function orList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return t('smart.sum.or', { list: items.slice(0, -1).join(', '), last: items.at(-1)! });
}

/** One condition in words. `names` gives a collection's name (null for one that was deleted). */
export function conditionSummary(c: Condition, names: (id: string) => string | null): string {
  const not = c.not === true;
  switch (c.field) {
    case 'kind':
    case 'type': {
      const list = orList(c.in.map((v) => valueLabel(c.field as 'kind' | 'type', v)));
      return not ? t('smart.sum.not', { list }) : list;
    }
    case 'tag':
      return t(not ? 'smart.sum.tagNot' : 'smart.sum.tag', { list: orList(c.in) });
    case 'site':
      return t(not ? 'smart.sum.siteNot' : 'smart.sum.site', { list: orList(c.in) });
    case 'collection': {
      const list = orList(c.in.map((id) => names(id) ?? t('smart.goneCollection')));
      return t(not ? 'smart.sum.inNot' : 'smart.sum.in', { list });
    }
    case 'text':
      return t(not ? 'smart.sum.textNot' : 'smart.sum.text', { words: c.has.trim() });
    case 'saved':
      return t(not ? 'smart.sum.savedNot' : 'smart.sum.saved', { count: c.days });
    case 'read':
      return t(c.is !== not ? 'smart.read.yes' : 'smart.read.no');
  }
}

/** The whole rule in words: its conditions joined by " · ", "Any of: …" when one is enough. */
export function ruleSummary(rule: SmartRule, names: (id: string) => string | null): string {
  const parts = rule.when.map((c) => conditionSummary(c, names)).join(' · ');
  return rule.match === 'any' && rule.when.length > 1 ? t('smart.sum.any', { list: parts }) : parts;
}

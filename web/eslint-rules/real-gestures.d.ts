import type { Rule } from 'eslint';

declare const rule: Rule.RuleModule;
export default rule;
/** The kind of synthetic gesture a `new X(...)` builds, or null when it builds none. */
export function gestureKind(node: unknown): string | null;
/**
 * The kind of element gesture a call fakes: `el.click()` in the page, or a Puppeteer call that
 * focuses with el.focus() first (`page.focus()`, `page.type()`, `handle.press()`); else null.
 */
export function elementGestureKind(node: unknown): string | null;

// Source audits for round 11's polish rules, run by vitest:motion_tokens and
// vitest:no_native_titles over web/src. They take a file's text and return what breaks a rule,
// so each track can see its own list (lib/owners.ts) and fix its own files.

export interface Finding {
  line: number;
  text: string;
}

const MOTION_PROPS = new Set([
  'transition',
  'transition-duration',
  'transition-timing-function',
  'animation',
  'animation-duration',
  'animation-timing-function',
]);

/** Token definitions may hold raw values: these are the tokens. */
const TOKEN_DEFS = /^--(dur(-fast|-slow|-type)?|ease-[\w-]+|default-transition-[\w-]+)$/;

/** Times that only switch motion off. */
const ZERO_TIME = /^0*(\.0*1?)?m?s$/;

function lineAt(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** Blanks comments, keeping offsets (and so line numbers). */
function blankComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
}

/** Removes every var(...) with its fallback: a fallback beside a token is allowed. */
function stripVars(value: string): string {
  let out = '';
  let i = 0;
  while (i < value.length) {
    if (value.startsWith('var(', i)) {
      let depth = 0;
      let j = i + 3;
      for (; j < value.length; j++) {
        if (value[j] === '(') depth++;
        else if (value[j] === ')' && --depth === 0) break;
      }
      out += 'var()';
      i = j + 1;
    } else out += value[i++];
  }
  return out;
}

function badMotionValue(value: string): string | null {
  // A loop (a spinner, a shimmer) keeps its own period.
  if (/\binfinite\b/.test(value)) return null;
  const v = stripVars(value);
  if (/cubic-bezier\(/.test(v)) return 'cubic-bezier';
  for (const m of v.matchAll(/(?<![\w.-])(\d*\.?\d+)(ms|s)\b/g)) {
    if (!ZERO_TIME.test(m[0])) return m[0];
  }
  if (/(?<![\w-])ease(-in|-out|-in-out)?(?![\w-])/.test(v)) return 'ease keyword';
  return null;
}

/** Raw durations and easings in a stylesheet (or the lines `owned` marks, when given). */
export function cssMotionFindings(css: string, owned?: (line: number) => boolean): Finding[] {
  const text = blankComments(css);
  const found: Finding[] = [];
  for (const m of text.matchAll(/(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]*)/g)) {
    const prop = m[1];
    const isToken = prop.startsWith('--');
    if (isToken ? TOKEN_DEFS.test(prop) || !/dur|ease|delay/.test(prop) : !MOTION_PROPS.has(prop))
      continue;
    const bad = badMotionValue(m[2]);
    if (!bad) continue;
    const line = lineAt(text, m.index ?? 0);
    if (owned && !owned(line)) continue;
    found.push({ line, text: `${prop}: ${m[2].trim().replace(/\s+/g, ' ')}` });
  }
  return found;
}

const TS_RULES: [RegExp, string][] = [
  [/(?<![\w-])duration-\d+\b/g, 'Tailwind duration-N'],
  [/(?<![\w-])duration-\[\d/g, 'Tailwind duration-[N]'],
  [/(?<![\w-])ease-\[/g, 'Tailwind ease-[…]'],
  [/cubic-bezier\(/g, 'cubic-bezier'],
  [/\bduration:\s*(?!0(?![.\d]))\d*\.?\d+/g, 'Motion duration literal'],
  [/\bease:\s*\[/g, 'Motion ease literal'],
  [/\b(transition|animation)(Duration)?\s*:\s*[`'"][^`'"]*?\d+m?s\b/g, 'inline style time'],
];

/** Raw durations and easings in TypeScript: class names, Motion transitions and inline styles. */
export function tsMotionFindings(source: string): Finding[] {
  const found: Finding[] = [];
  const lines = source.split('\n');
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*)/.test(text)) return;
    for (const [re, label] of TS_RULES) {
      re.lastIndex = 0;
      if (re.test(text)) found.push({ line: i + 1, text: `${label}: ${text.trim()}` });
    }
  });
  return found;
}

const INTERACTIVE_TAGS = /^(button|a|input|select|textarea|summary)$/;
const INTERACTIVE_COMPONENTS = /^(Button|[\w.]*(Trigger|Item|Close|Link))$/;
const INTERACTIVE_ATTRS = /\b(onClick|onPointerDown|onMouseDown|onKeyDown|href|tabIndex|role=)/;

/** The tag that holds the attribute at `at`: its name and its text up to its `>`. */
function enclosingTag(src: string, at: number): { name: string; text: string } | null {
  let depth = 0;
  let start = -1;
  for (let i = at - 1; i >= 0; i--) {
    const c = src[i];
    if (c === '}') depth++;
    else if (c === '{') depth--;
    else if (depth === 0 && c === '<' && /[A-Za-z]/.test(src[i + 1] ?? '')) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  depth = 0;
  let end = src.length;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && c === '>' && src[i - 1] !== '=') {
      end = i + 1;
      break;
    }
  }
  const text = src.slice(start, end);
  const name = /^<([A-Za-z][\w.]*)/.exec(text)?.[1] ?? '';
  return { name, text };
}

/** `title=` on interactive elements (R-57): use `Tip` instead. */
export function nativeTitleFindings(source: string): Finding[] {
  const found: Finding[] = [];
  for (const m of source.matchAll(/(?<=\s)title=/g)) {
    const at = m.index ?? 0;
    const tag = enclosingTag(source, at);
    if (!tag) continue;
    const lower = /^[a-z]/.test(tag.name);
    const interactive = lower
      ? INTERACTIVE_TAGS.test(tag.name) || INTERACTIVE_ATTRS.test(tag.text)
      : INTERACTIVE_COMPONENTS.test(tag.name);
    if (!interactive) continue;
    found.push({ line: lineAt(source, at), text: `<${tag.name} title=…>` });
  }
  return found;
}

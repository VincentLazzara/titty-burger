// vitest:markdown (WP-2.18): the quick-note formatting bar writes Markdown and a second click
// removes the format.
import { describe, expect, it } from 'vitest';
import { applyFormat, diff, type Format, type TextState } from './markdown';

/** `|` marks a collapsed cursor; `[` and `]` mark a selection. */
function parse(marked: string): TextState {
  const caret = marked.indexOf('|');
  if (caret >= 0) {
    const text = marked.replace('|', '');
    return { text, start: caret, end: caret };
  }
  const start = marked.indexOf('[');
  const end = marked.indexOf(']') - 1;
  return { text: marked.replace('[', '').replace(']', ''), start, end };
}

function show(s: TextState): string {
  if (s.start === s.end) return `${s.text.slice(0, s.start)}|${s.text.slice(s.start)}`;
  return `${s.text.slice(0, s.start)}[${s.text.slice(s.start, s.end)}]${s.text.slice(s.end)}`;
}

const apply = (marked: string, format: Format) => show(applyFormat(parse(marked), format));

describe('formatting bar', () => {
  it.each([
    ['heading', 'Walnut| table', '# Walnut| table'],
    ['heading', '# Walnut| table', 'Walnut| table'],
    ['heading', '### Old|', 'Old|'],
    ['heading', '|', '# |'],
    ['bullets', '[legs\nscrews]', '[- legs\n- screws]'],
    ['bullets', '[- legs\n- screws]', '[legs\nscrews]'],
    ['bullets', 'a\n[b\n\nc]\nd', 'a\n[- b\n\n- c]\nd'],
    ['numbers', '[one\ntwo\nthree]', '[1. one\n2. two\n3. three]'],
    ['numbers', '[1. one\n2. two]', '[one\ntwo]'],
    ['bold', 'a [word] b', 'a **[word]** b'],
    ['bold', 'a **[word]** b', 'a [word] b'],
    ['bold', 'a [**word**] b', 'a [word] b'],
    ['bold', 'a [word ]b', 'a **[word]** b'],
    ['bold', 'a | b', 'a **|** b'],
    ['italic', '[word]', '_[word]_'],
    ['link', 'see [the shop]', 'see [the shop]([https://])'],
    ['link', '[https://example.com/x]', '[|](https://example.com/x)'],
    ['link', '|', '[]([https://])'],
    ['code', 'x\n[let a = 1;\nlet b = 2;]\ny', 'x\n```\n[let a = 1;\nlet b = 2;]\n```\ny'],
    ['code', '|', '```\n|\n```'],
    ['code', 'x\n```\n[let a = 1;]\n```\ny', 'x\n[let a = 1;]\ny'],
    ['code', '```\nlet| a\n```', '[let a]'],
  ] as const)('%s: %j -> %j', (format, before, after) => {
    expect(apply(before, format)).toBe(after);
  });

  it('a selection that ends at the start of the next line leaves that line alone', () => {
    expect(apply('[one\n]two', 'bullets')).toBe('[- one]\ntwo');
  });
});

describe('diff', () => {
  it.each([
    ['abc', 'abc', { from: 3, to: 3, insert: '' }],
    ['word', '**word**', { from: 0, to: 4, insert: '**word**' }],
    ['a b', 'a **b**', { from: 2, to: 3, insert: '**b**' }],
    ['a\nb', '# a\nb', { from: 0, to: 0, insert: '# ' }],
    ['# x', 'x', { from: 0, to: 2, insert: '' }],
    ['aaa', 'aaaa', { from: 3, to: 3, insert: 'a' }],
  ])('%j -> %j', (before, after, expected) => {
    const d = diff(before, after);
    expect(d).toEqual(expected);
    expect(before.slice(0, d.from) + d.insert + before.slice(d.to)).toBe(after);
  });
});

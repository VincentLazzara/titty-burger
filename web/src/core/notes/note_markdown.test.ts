// vitest:note_markdown (WP-10.25, ADR-0017, R-30, R-31, R-32): a note's body_md as the notebook's
// blocks and back. Every fixture case writes its markers exactly; opening and closing a note writes
// nothing; editing one block leaves every other block byte for byte; Mac notes keep their single
// newlines; pictures and sketches parse and write; syntax the notebook does not know stays text.
import { describe, expect, it } from 'vitest';
import { readFixture } from '@/test/fixtures';
import {
  docUnits,
  noteDoc,
  noteAssets,
  parseNote,
  writeNote,
  type DocJSON,
  type NoteUnit,
} from './markdown';

interface FormatCase {
  id: string;
  text: string;
  expected: string;
}

const cases = readFixture<{ cases: FormatCase[] }>('note-format-cases.json').cases;

/** The note after the notebook shows `md` and nothing changes. */
const reopen = (md: string) => writeNote(noteDoc(parseNote(md)), parseNote(md));

/** `md` with its doc changed by `edit`, written against `md`. */
function edited(md: string, edit: (doc: DocJSON) => void): string {
  const base = parseNote(md);
  const doc = structuredClone(noteDoc(base));
  edit(doc);
  return writeNote(doc, base);
}

/** Written from nothing: the notebook's own Markdown for the doc of `md`. */
const canonical = (md: string) => writeNote(noteDoc(parseNote(md)), parseNote(''));

const text = (node: DocJSON | undefined): string =>
  node?.text ??
  (node?.content ?? []).map((c) => (c.type === 'hardBreak' ? '\n' : text(c))).join('');

/** Appends `more` to the last text of the node. */
function append(node: DocJSON, more: string): void {
  const texts: DocJSON[] = [];
  const walk = (n: DocJSON) => {
    if (n.type === 'text') texts.push(n);
    (n.content ?? []).forEach(walk);
  };
  walk(node);
  const last = texts.at(-1);
  if (last) last.text = `${last.text}${more}`;
  else node.content = [{ type: 'text', text: more }];
}

const MAC_NOTES = [
  'socks\nchargers\nthe good camera',
  '# Packing\n\n- socks\n- chargers\n\n1. book flights\n2. pack\n\nDone *soon*.',
  'Groceries\n- milk\n- eggs\nthen the bakery',
  '* star bullet\n+ plus bullet\n\n__strong__ and *em* and ***both***',
  '  indented line\ntrailing spaces   \n\n\n\n\nafter a gap',
  '- [ ] call mom\n- [x] water plants\n  - [ ] nested task\n    more of it',
  '> a quote\n> two lines\n>\n> - with a list',
  '```swift\nlet x = 1\n\n\nprint(x)\n```\nafter code',
  '| a | b |\n|---|---|\n| 1 | 2 |\n\n<div>html</div>\n\n[^1]: a footnote\n\nSetext\n===',
  '1. one\n1. two\n1. three',
  '3) third\n4) fourth\n\n10. ten',
  '\n\nleading blank lines\n',
  'windows\r\nline endings\r\n',
  '![Photo](saver-asset:0190a4b2-7c1d-7e00-8000-000000000001)\n\n![Sketch](saver-asset:0190a4b2-7c1d-7e00-8000-000000000002 "saver-sketch:0190a4b2-7c1d-7e00-8000-000000000003")',
  '![remote](https://example.com/a.png) and [a link](https://example.com "title")',
  'snake_case_name, 2 * 3 = 6, ~tilde~, \\*escaped\\*',
  '#hashtag and #another\n####### seven',
  '---\n***\n___',
  '',
  '\n',
];

describe('the fixture cases', () => {
  it.each(cases)('$id: the notebook writes the markers', ({ expected }) => {
    expect(reopen(expected)).toBe(expected);
    expect(canonical(expected)).toBe(expected);
  });
});

describe('opening and closing a note', () => {
  it.each(MAC_NOTES)('writes nothing for %j', (md) => {
    expect(reopen(md)).toBe(md);
  });

  it('an empty paragraph the editor adds at the end writes nothing', () => {
    const md = 'socks\nchargers';
    expect(edited(md, (doc) => doc.content!.push({ type: 'paragraph' }))).toBe(md);
  });
});

describe('editing one block', () => {
  it('rewrites that block only, every other block byte for byte', () => {
    const md = MAC_NOTES[3] + '\n\n' + MAC_NOTES[8];
    const out = edited(md, (doc) => append(doc.content![0].content![1], ' more'));
    expect(out).toBe(md.replace('+ plus bullet', '+ plus bullet more'));
  });

  it('keeps a Mac note’s single newlines as lines', () => {
    const md = 'socks\nchargers\nthe good camera';
    const doc = noteDoc(parseNote(md));
    expect(doc.content).toHaveLength(1);
    expect(doc.content![0].content!.filter((c) => c.type === 'hardBreak')).toHaveLength(2);
    expect(edited(md, (d) => append(d.content![0], '!'))).toBe('socks\nchargers\nthe good camera!');
  });

  it('keeps the blocks around a new paragraph', () => {
    const md = 'Groceries\n- milk\n- eggs\nthen the bakery';
    const out = edited(md, (doc) =>
      doc.content!.splice(2, 0, { type: 'paragraph', content: [{ type: 'text', text: 'new' }] }),
    );
    expect(out).toBe('Groceries\n- milk\n- eggs\n\nnew\n\nthen the bakery');
    expect(reopen(out)).toBe(out);
  });

  it('adds a list item with the list’s own separator', () => {
    const md = '# Packing\n\n- socks\n- chargers';
    const out = edited(md, (doc) =>
      doc.content![1].content!.push({
        type: 'listItem',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'camera' }] }],
      }),
    );
    expect(out).toBe('# Packing\n\n- socks\n- chargers\n- camera');
  });

  it('renumbers a numbered list that counted, and keeps a list of ones as ones', () => {
    const counted = '1. one\n2. two';
    const out = edited(counted, (doc) =>
      doc.content![0].content!.unshift({
        type: 'listItem',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'zero' }] }],
      }),
    );
    expect(out).toBe('1. zero\n2. one\n3. two');
    const ones = '1. one\n1. two';
    const kept = edited(ones, (doc) => append(doc.content![0].content![1], '!'));
    expect(kept).toBe('1. one\n1. two!');
  });

  it('checks a to-do by rewriting its line only', () => {
    const md = 'Today\n\n- [ ] call mom\n- [ ] water plants';
    const out = edited(md, (doc) => {
      doc.content![1].content![1].attrs = { checked: true };
    });
    expect(out).toBe('Today\n\n- [ ] call mom\n- [x] water plants');
  });

  it('writes a deleted block’s neighbours as they were', () => {
    const md = 'a\n\nb\n\nc';
    expect(edited(md, (doc) => doc.content!.splice(1, 1))).toBe('a\n\nc');
  });

  it('keeps the note’s leading and trailing blank lines', () => {
    const md = '\n\nleading blank lines\n';
    expect(edited(md, (doc) => append(doc.content![0], '!'))).toBe('\n\nleading blank lines!\n');
  });
});

describe('pictures and sketches', () => {
  const photo = '0190a4b2-7c1d-7e00-8000-000000000001';
  const png = '0190a4b2-7c1d-7e00-8000-000000000002';
  const data = '0190a4b2-7c1d-7e00-8000-000000000003';

  it('parse as their own blocks', () => {
    const doc = noteDoc(parseNote(MAC_NOTES[13]));
    expect(doc.content).toEqual([
      { type: 'noteImage', attrs: { asset: photo, alt: 'Photo' } },
      { type: 'sketch', attrs: { png, data, alt: 'Sketch' } },
    ]);
    expect(noteAssets(MAC_NOTES[13])).toEqual([photo, png, data]);
  });

  it('write as references', () => {
    const out = writeNote(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Garden' }] },
          { type: 'noteImage', attrs: { asset: photo, alt: 'Photo' } },
          { type: 'sketch', attrs: { png, data, alt: 'Sketch' } },
          { type: 'sketch', attrs: { png: null, data: null, alt: 'Sketch' } },
        ],
      },
      parseNote(''),
    );
    expect(out).toBe(
      `Garden\n\n![Photo](saver-asset:${photo})\n\n![Sketch](saver-asset:${png} "saver-sketch:${data}")`,
    );
  });

  it('a new sketch rewrites only its own line', () => {
    const md = `Plan\n\n![Sketch](saver-asset:${png} "saver-sketch:${data}")\n\nafter`;
    const next = '0190a4b2-7c1d-7e00-8000-0000000000aa';
    const out = edited(md, (doc) => {
      doc.content![1].attrs = { png: next, data: next.replace('aa', 'bb'), alt: 'Sketch' };
    });
    expect(out).toBe(
      `Plan\n\n![Sketch](saver-asset:${next} "saver-sketch:${next.replace('aa', 'bb')}")\n\nafter`,
    );
  });

  it('a picture’s alt text survives brackets', () => {
    const md = `![a [b] c](saver-asset:${photo})`;
    expect(noteDoc(parseNote(md)).content![0].attrs).toEqual({ asset: photo, alt: 'a [b] c' });
    expect(canonical(md)).toBe(`![a \\[b\\] c](saver-asset:${photo})`);
    expect(reopen(md)).toBe(md);
  });
});

describe('what the notebook does not know', () => {
  it('stays text, and an edit of that text keeps what it shows', () => {
    const md = '| a | b |\n|---|---|';
    const doc = noteDoc(parseNote(md));
    expect(doc.content).toHaveLength(1);
    expect(text(doc.content![0])).toBe('| a | b |\n|---|---|');
    const out = edited(md, (d) => append(d.content![0], ' x'));
    expect(text(noteDoc(parseNote(out)).content![0])).toBe('| a | b |\n|---|---| x');
  });

  it('keeps a remote picture and an unsafe link as text', () => {
    const doc = noteDoc(parseNote('![remote](https://example.com/a.png) [x](javascript:alert(1))'));
    expect(doc.content![0].content).toEqual([
      { type: 'text', text: '![remote](https://example.com/a.png) [x](javascript:alert(1))' },
    ]);
  });

  it('reads links, emphasis, strike and code', () => {
    const doc = noteDoc(parseNote('[a](https://x.org) **b** _c_ *d* ~~e~~ `f` __g__'));
    expect(doc.content![0].content).toEqual([
      { type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href: 'https://x.org' } }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'b', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'c', marks: [{ type: 'italic' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'd', marks: [{ type: 'italic' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'e', marks: [{ type: 'strike' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'f', marks: [{ type: 'code' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'g', marks: [{ type: 'bold' }] },
    ]);
  });
});

describe('the writer', () => {
  const docs: [string, DocJSON[]][] = [
    [
      'literal markers',
      [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '# not a heading *star* _under_ snake_case [x] `tick` ~~s~~ \\' },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '- not a bullet' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '1. not a number' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '> not a quote' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '---' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a line' },
            { type: 'hardBreak' },
            { type: 'text', text: '- then a dash' },
          ],
        },
      ],
    ],
    [
      'marks at word edges',
      [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'un' },
            { type: 'text', text: 'believ', marks: [{ type: 'italic' }] },
            { type: 'text', text: 'able ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' end' },
            { type: 'text', text: ' a`b', marks: [{ type: 'code' }] },
            {
              type: 'text',
              text: 'link',
              marks: [{ type: 'link', attrs: { href: 'https://a.b/c d' } }],
            },
          ],
        },
      ],
    ],
    [
      'nested lists, quotes and code',
      [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
                {
                  type: 'orderedList',
                  attrs: { start: 9 },
                  content: [
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nine' }] }],
                    },
                    {
                      type: 'listItem',
                      content: [
                        {
                          type: 'paragraph',
                          content: [
                            { type: 'text', text: 'ten' },
                            { type: 'hardBreak' },
                            { type: 'text', text: 'more' },
                          ],
                        },
                        {
                          type: 'taskList',
                          content: [
                            {
                              type: 'taskItem',
                              attrs: { checked: true },
                              content: [
                                { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'q' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'r' }] },
          ],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'js' },
          content: [{ type: 'text', text: 'a\n```\nb' }],
        },
        { type: 'horizontalRule' },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'after a gap' }] },
      ],
    ],
  ];

  it.each(docs)('%s read back as written', (_name, content) => {
    const doc: DocJSON = { type: 'doc', content };
    const md = writeNote(doc, parseNote(''));
    const back: NoteUnit[] = docUnits(noteDoc(parseNote(md)));
    expect(back).toEqual(docUnits(doc));
    expect(reopen(md)).toBe(md);
  });
});

describe('any text with any marks', () => {
  // A small seeded generator: the same cases on every run.
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const CHARS = [
    'a',
    'b',
    ' ',
    '*',
    '_',
    '~',
    '`',
    '[',
    ']',
    '\\',
    '#',
    '-',
    '>',
    '1',
    '.',
    '!',
    '(',
    ')',
    'é',
  ];
  const MARKS = ['bold', 'italic', 'strike', 'code'] as const;
  const word = () => Array.from({ length: 1 + rand(6) }, () => CHARS[rand(CHARS.length)]).join('');

  it('reads back what it wrote, 400 random paragraphs', () => {
    for (let n = 0; n < 400; n++) {
      const content: DocJSON[] = [];
      const runs = 1 + rand(4);
      for (let r = 0; r < runs; r++) {
        if (rand(6) === 0) {
          content.push({ type: 'hardBreak' });
          continue;
        }
        const marks = MARKS.filter(() => rand(3) === 0).map((type) => ({ type }));
        const code = marks.some((m) => m.type === 'code');
        // Spaces at a mark's edge move outside it, so marked text starts and ends with a letter.
        const text = marks.length && !code ? `a${word()}b` : word();
        content.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
      }
      const doc: DocJSON = { type: 'doc', content: [{ type: 'paragraph', content }] };
      const md = writeNote(doc, parseNote(''));
      const want = docUnits(doc);
      const got = docUnits(noteDoc(parseNote(md)));
      // Leading and trailing line breaks and blank lines inside a paragraph cannot be written.
      const lines = text(doc.content![0]).split('\n');
      if (lines.some((l) => !l.trim())) continue;
      expect({ md, got }).toEqual({ md, got: want });
    }
  });
});

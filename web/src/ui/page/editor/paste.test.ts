// @vitest-environment jsdom
// vitest:page_paste (E2, docs/quality/2026-11-29-first-use.md; the user, 2026-11-29: "Can't paste
// notes without the whole thing borking", "WHY IS EVERY LINE A NEW LINE"): what pasted text and
// clipboard HTML become. Markdown headings, lists with their nesting, numbered lists, to-dos,
// quotes, code fences and dividers keep their structure; **bold**, _italic_, `code` and
// [links](url) keep their marks; a short line above a list is its heading.
import { describe, expect, it } from 'vitest';
import { clipboardBlocks, htmlBlocks, inlineMarkdown, isPlainLine, pastedBlocks } from './paste';

const t = (text: string, ...marks: string[]) =>
  marks.length
    ? { type: 'text', text, marks: marks.map((type) => ({ type })) }
    : { type: 'text', text };
const link = (text: string, href: string) => ({
  type: 'text',
  text,
  marks: [{ type: 'link', attrs: { href } }],
});
const doc = (...content: unknown[]) => ({ type: 'paragraph', content });
const block = (style: string, content: unknown[], extra: Record<string, unknown> = {}) => ({
  kind: 'text',
  style,
  doc: doc(...content),
  ...extra,
});
const line = (style: string, text: string, extra: Record<string, unknown> = {}) =>
  block(style, [t(text)], extra);

// The user's notes as they pasted them into the Organization page (2026-11-29).
const CLOSET = `Closet
- Closet as the charging spot (for the vacuum (?)). Downstairs closet probably has no outlet
- Downstairs: big broom plus a handheld broom
- Maybe a second corded one (vacuum?) downstairs
- Easy to grab, but not mounted on the doors
- Use the open-door space for storage
- Inside of door: something fun to see when it opens.
- Maybe a bar theme inside with bar wallpaper
- Candy jars: clear, not airtight, easy to open, filled with Skittles`;

describe('pasted plain text', () => {
  it('reads the user’s notes as a heading over its list, every line in order', () => {
    const blocks = pastedBlocks(CLOSET);
    expect(blocks[0]).toEqual(line('heading', 'Closet'));
    expect(blocks.slice(1).map((b) => (b.kind === 'text' ? b.style : b.kind))).toEqual(
      Array(8).fill('bullet'),
    );
    expect(blocks[1]).toEqual(
      line(
        'bullet',
        'Closet as the charging spot (for the vacuum (?)). Downstairs closet probably has no outlet',
      ),
    );
    expect(blocks[8]).toEqual(
      line('bullet', 'Candy jars: clear, not airtight, easy to open, filled with Skittles'),
    );
  });

  it('makes one block per line, reading their markers', () => {
    expect(
      pastedBlocks(
        'Packing list\n\n- passport\n- [ ] book the tram\n* [x] tickets\n1. Alfama\n> slow down\n---\n## Days',
      ),
    ).toEqual([
      line('heading', 'Packing list'),
      line('bullet', 'passport'),
      line('todo', 'book the tram', { checked: false }),
      line('todo', 'tickets', { checked: true }),
      line('number', 'Alfama'),
      line('quote', 'slow down'),
      { kind: 'divider' },
      line('subtitle', 'Days'),
    ]);
  });

  it('reads # to #### as the heading styles, deeper ones as strong', () => {
    expect(pastedBlocks('# A\n## B\n### C\n#### D\n###### E')).toEqual([
      line('title', 'A'),
      line('subtitle', 'B'),
      line('heading', 'C'),
      line('strong', 'D'),
      line('strong', 'E'),
    ]);
  });

  it('keeps a list’s nesting from its indentation, tabs or spaces', () => {
    expect(
      pastedBlocks('- Kitchen\n  - Sink\n    - Pipes\n  - Pantry\n- Hall\n\t1. Coats\n\t2. Shoes'),
    ).toEqual([
      line('bullet', 'Kitchen'),
      line('bullet', 'Sink', { indent: 1 }),
      line('bullet', 'Pipes', { indent: 2 }),
      line('bullet', 'Pantry', { indent: 1 }),
      line('bullet', 'Hall'),
      line('number', 'Coats', { indent: 1 }),
      line('number', 'Shoes', { indent: 1 }),
    ]);
  });

  it('goes on with a list item on an indented line under it, on a line of its own', () => {
    expect(pastedBlocks('- Pantry\n  oats, rice\n- Hall')).toEqual([
      block('bullet', [t('Pantry'), { type: 'hardBreak' }, t('oats, rice')]),
      line('bullet', 'Hall'),
    ]);
  });

  it('keeps a fenced block of code in one block, lines and spaces as they are', () => {
    expect(pastedBlocks('Run:\n```sh\nmake test\n  make coverage\n```\nDone.')).toEqual([
      line('body', 'Run:'),
      block('body', [t('make test', 'code'), { type: 'hardBreak' }, t('  make coverage', 'code')]),
      line('body', 'Done.'),
    ]);
  });

  it('joins a quote’s lines in one quote', () => {
    expect(pastedBlocks('> one\n> two\n\n> three')).toEqual([
      block('quote', [t('one'), { type: 'hardBreak' }, t('two')]),
      line('quote', 'three'),
    ]);
  });

  it('keeps inline marks: bold, italic, strike, code, highlight and links', () => {
    expect(
      pastedBlocks('- **Buy** _soon_ ~~not~~ `rm -rf` ==hi== [shop](https://ikea.com)'),
    ).toEqual([
      block('bullet', [
        t('Buy', 'bold'),
        t(' '),
        t('soon', 'italic'),
        t(' '),
        t('not', 'strike'),
        t(' '),
        t('rm -rf', 'code'),
        t(' '),
        t('hi', 'highlight'),
        t(' '),
        link('shop', 'https://ikea.com'),
      ]),
    ]);
  });

  it('keeps a line that only looks like a marker as text, and handles CRLF', () => {
    expect(pastedBlocks('-5 degrees\r\n#hashtag\r\n! wow\r\nsnake_case_name')).toEqual([
      line('body', '-5 degrees'),
      line('body', '#hashtag'),
      line('body', '! wow'),
      line('body', 'snake_case_name'),
    ]);
  });

  it('does not make a sentence above a list its heading', () => {
    const blocks = pastedBlocks('We still need to decide what goes where.\n- shelves');
    expect(blocks[0]).toEqual(line('body', 'We still need to decide what goes where.'));
    // A line that is all bold above a list is its heading, without the bold.
    expect(pastedBlocks('**Pantry**\n- oats\n- rice')[0]).toEqual(line('heading', 'Pantry'));
    // Review, 2026-11-29: no heading for a short line above one item, a line over 40 characters,
    // or one ending in punctuation; a colon makes one item enough.
    expect(pastedBlocks('Buy milk\n- skim')[0]).toEqual(line('body', 'Buy milk'));
    expect(pastedBlocks('Things to sort out in the hall closet soon\n- a\n- b')[0]).toEqual(
      line('body', 'Things to sort out in the hall closet soon'),
    );
    expect(pastedBlocks('Shelves (maybe)\n- a\n- b')[0]).toEqual(line('body', 'Shelves (maybe)'));
    expect(pastedBlocks('Pantry:\n- oats')[0]).toEqual(line('heading', 'Pantry:'));
    expect(pastedBlocks('- a\n- b\nnote\n- c')[2]).toEqual(line('body', 'note'));
  });

  it('gives nothing for blank text', () => {
    expect(pastedBlocks('\n  \n')).toEqual([]);
  });
});

describe('inline Markdown', () => {
  it('nests marks and leaves lone stars and underscores alone', () => {
    expect(inlineMarkdown('**bold _both_**')).toEqual([
      t('bold ', 'bold'),
      t('both', 'bold', 'italic'),
    ]);
    expect(inlineMarkdown('2 * 3 * 4 and a_b_c')).toEqual([t('2 * 3 * 4 and a_b_c')]);
    expect(inlineMarkdown('\\*not\\*')).toEqual([t('*not*')]);
  });

  it('links bare web addresses without the sentence’s full stop, and refuses other schemes', () => {
    expect(inlineMarkdown('see https://ikea.com/x.')).toEqual([
      t('see '),
      link('https://ikea.com/x', 'https://ikea.com/x'),
      t('.'),
    ]);
    expect(inlineMarkdown('[x](javascript:alert(1))')).toEqual([t('[x](javascript:alert(1))')]);
  });
});

describe('clipboard HTML', () => {
  it('reads a chat app’s answer: paragraphs, lists, nesting, marks and code', () => {
    const html = `<p>Closet</p><ul><li><p>Closet as the <strong>charging</strong> spot</p>
      <ul><li>outlet?</li></ul></li><li><p>Use <code>door</code> space</p></li></ul>
      <ol><li>Measure</li><li>Buy</li></ol><pre><code>shelf = 24in\nhooks = 3\n</code></pre>
      <blockquote><p>Keep it fun</p></blockquote><hr><h2>Pantry</h2>`;
    expect(htmlBlocks(html)).toEqual([
      line('heading', 'Closet'),
      block('bullet', [t('Closet as the '), t('charging', 'bold'), t(' spot')]),
      line('bullet', 'outlet?', { indent: 1 }),
      block('bullet', [t('Use '), t('door', 'code'), t(' space')]),
      line('number', 'Measure'),
      line('number', 'Buy'),
      block('body', [t('shelf = 24in', 'code'), { type: 'hardBreak' }, t('hooks = 3', 'code')]),
      line('quote', 'Keep it fun'),
      { kind: 'divider' },
      line('subtitle', 'Pantry'),
    ]);
  });

  it('reads Google Docs: its wrapper is not bold, its spans’ weights and slants are', () => {
    const html = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">
      <h1 dir="ltr"><span style="font-weight:400">Rooms</span></h1>
      <p dir="ltr"><span style="font-weight:700">Hall</span><span style="font-weight:400"> and </span><span style="font-style:italic">stairs</span></p>
      <ul><li dir="ltr" aria-level="1"><p dir="ltr"><span>Coats</span></p></li>
      <li dir="ltr" aria-level="2"><p dir="ltr"><span>Hooks</span></p></li></ul><br></b>`;
    expect(htmlBlocks(html)).toEqual([
      line('title', 'Rooms'),
      block('body', [t('Hall', 'bold'), t(' and '), t('stairs', 'italic')]),
      line('bullet', 'Coats'),
      line('bullet', 'Hooks', { indent: 1 }),
    ]);
  });

  it('reads to-dos from checkboxes and safe links only', () => {
    const html = `<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" checked> Drill</li>
      <li class="task-list-item"><input type="checkbox"> <a href="https://ikea.com">Shelf</a></li>
      <li><a href="javascript:x()">bad</a></li></ul>`;
    expect(htmlBlocks(html)).toEqual([
      line('todo', 'Drill', { checked: true }),
      block('todo', [link('Shelf', 'https://ikea.com')], { checked: false }),
      line('bullet', 'bad'),
    ]);
  });

  it('leaves HTML without structure or marks to the plain text (a code editor’s colors)', () => {
    const html =
      '<div style="color:#d4d4d4"><div><span style="color:#569cd6">- a</span></div><div><span>- b</span></div></div>';
    expect(htmlBlocks(html)).toBeNull();
    expect(clipboardBlocks({ html, text: '- a\n- b' })).toEqual([
      line('bullet', 'a'),
      line('bullet', 'b'),
    ]);
  });

  it('pastes one plain line as the editor would', () => {
    expect(isPlainLine(clipboardBlocks({ html: '', text: 'just words' }))).toBe(true);
    expect(isPlainLine(clipboardBlocks({ html: '', text: '**bold** words' }))).toBe(false);
    expect(isPlainLine(clipboardBlocks({ html: '', text: '- item' }))).toBe(false);
  });
});

describe('a huge paste', () => {
  it('reads a long line of unmatched marks and thousands of lines in linear time', () => {
    const stars = `${'*a '.repeat(20_000)}`;
    let t = performance.now();
    expect(inlineMarkdown(stars)).toHaveLength(1);
    expect(performance.now() - t).toBeLessThan(500);
    const lines = Array.from({ length: 5_000 }, (_, n) => `- item **${n}** with \`code\``).join(
      '\n',
    );
    t = performance.now();
    expect(pastedBlocks(lines)).toHaveLength(5_000);
    expect(performance.now() - t).toBeLessThan(1_500);
  });
});

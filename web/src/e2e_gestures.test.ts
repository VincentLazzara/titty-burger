// e2e specs perform gestures (round 2 of 2026-11-29, agent brief "Definition of done for
// interactive work"): the rule `saver/real-gestures` (eslint-rules/real-gestures.js) and the
// allow-list it reads, web/e2e/synthetic-gestures.json. The last tests run the rule over each
// file in web/e2e that the repo keeps (not an agent's git-ignored zz_* scratch): one fails while
// its file builds a paste, a drag or an input event by hand that the list does not name with its
// reason.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import realGestures from '../eslint-rules/real-gestures.js';
import allowList from '../e2e/synthetic-gestures.json';

interface Entry {
  file: string;
  kind: string;
  count: number;
  why: string;
  /** A real gesture would do; the entry is debt to pay, not a blind spot. */
  debt?: string;
}

const linter = new Linter({ configType: 'flat' });
const configFor = (allow: Entry[]) => [
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    // The specs' own eslint-disable comments name typescript-eslint's rules: known, not judged.
    linterOptions: { reportUnusedDisableDirectives: 'off' as const },
    plugins: {
      saver: { rules: { 'real-gestures': realGestures } },
      '@typescript-eslint': tseslint.plugin,
    },
    rules: { 'saver/real-gestures': ['error', { allow }] as Linter.RuleEntry },
  },
];
/** This rule's findings, and a file that does not parse. */
const verify = (code: string, allow: Entry[], file: string) =>
  linter
    .verify(code, configFor(allow), file)
    .filter((m) => m.fatal || m.ruleId === 'saver/real-gestures');
const lint = (code: string, allow: Entry[] = [], file = 'web_x.spec.ts') =>
  verify(code, allow, file).map((m) => m.message);

describe('saver/real-gestures', () => {
  it('flags a hand-built paste, drop, drag and input event', () => {
    expect(lint("const e = new ClipboardEvent('paste', { bubbles: true });")).toHaveLength(1);
    expect(lint("el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt }));")).toHaveLength(1);
    expect(lint('el.dispatchEvent(new DragEvent(type, {}));')).toHaveLength(1);
    expect(lint("el.dispatchEvent(new Event('paste'));")).toHaveLength(1);
    expect(lint("el.dispatchEvent(new CustomEvent('drop'));")).toHaveLength(1);
    expect(lint("el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));")).toHaveLength(
      1,
    );
    expect(lint("t.dispatchEvent(new PointerEvent('pointerdown', { button: 0 }));")).toHaveLength(
      1,
    );
    expect(lint("g.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));")).toHaveLength(1);
    expect(lint("window.dispatchEvent(new Event('focus'));")).toHaveLength(1);
  });

  // HTMLElement.click() is a synthetic click: no pointerdown, no pointer path, no focus change
  // (round 2's review of the harness's click(), which was el.click()). focus() and blur() move the
  // focus with no press or Tab.
  it('flags a click, focus or blur called on an element in the page', () => {
    expect(
      lint("await page.evaluate(() => document.querySelector<HTMLElement>('b')!.click());"),
    ).toEqual([expect.stringMatching(/^A synthetic el\.click\(\)/)]);
    expect(lint("await page.$eval('b', (e) => (e as HTMLElement).click());")).toHaveLength(1);
    expect(lint("await page.$$eval('b', (es) => es.forEach((e) => e.focus()));")).toEqual([
      expect.stringMatching(/^A synthetic el\.focus\(\)/),
    ]);
    expect(
      lint('await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());'),
    ).toEqual([expect.stringMatching(/^A synthetic el\.blur\(\)/)]);
    expect(
      lint('await page.evaluate((s) => { const b = document.querySelector(s); b.click(); }, sel);'),
    ).toHaveLength(1);
  });

  // Puppeteer's page.focus(selector), page.type(selector, text) and an ElementHandle's focus(),
  // type() and press() run el.focus() in the page first: no press, no Tab (round 2's second
  // review; the rule saw only el.focus() written in the page).
  it('flags a Puppeteer call that puts the focus with el.focus() first', () => {
    expect(lint("await page.focus('[data-quick-note]');")).toEqual([
      expect.stringMatching(/^A synthetic page\.focus\(\)/),
    ]);
    expect(lint("const h = await page.$('input');\nawait h!.focus();")).toHaveLength(1);
    expect(lint('await page.type(\'input[type="email"]\', user.email);')).toEqual([
      expect.stringMatching(/^A synthetic page\.type\(\)/),
    ]);
    expect(lint("await frame.type('textarea', 'Pins');")).toHaveLength(1);
    expect(lint("const h = await page.$('input');\nawait h!.type('oak');")).toHaveLength(1);
    expect(lint("const h = await page.$('input');\nawait h!.press('Enter');")).toEqual([
      expect.stringMatching(/^A synthetic handle\.press\(\)/),
    ]);
    // el.focus() in the page with its options is the same fake.
    expect(
      lint("await page.$eval('i', (e) => (e as HTMLElement).focus({ preventScroll: true }));"),
    ).toHaveLength(1);
  });

  it('leaves the real keyboard and the harness’s press() alone', () => {
    expect(
      lint(
        [
          "await page.keyboard.type('Reds');",
          "await on.keyboard.press('Enter');",
          'await press(page, \'input[type="email"]\');',
          "await press(page, { selector: 'button', text: 'Undo' }, { count: 2 });",
          "await page.keyboard.down('Shift');",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('leaves Puppeteer’s own presses and element clicks outside the page alone', () => {
    expect(
      lint(
        [
          "const close = await page.$('button');",
          'if (close) await close.click();',
          "await page.click('button');",
          'await harnessClick(page, "Undo");',
          "await page.evaluate(() => document.querySelector('b')!.getBoundingClientRect());",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('leaves real input and app events alone', () => {
    expect(
      lint(
        [
          "await page.keyboard.press('Enter');",
          'await page.mouse.move(1, 2, { steps: 8 });',
          "await page.mouse.click(1, 2, { button: 'right' });",
          "await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);",
          "document.dispatchEvent(new CustomEvent('saver:tag-selection'));",
          "window.dispatchEvent(new Event('resize'));",
          'const dt = new DataTransfer();',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('allows what the list names for that file, by count', () => {
    const entry = (count: number): Entry => ({
      file: 'web_x.spec.ts',
      kind: 'DragEvent',
      count,
      why: 'a native drop',
    });
    const two =
      "a.dispatchEvent(new DragEvent('dragover'));\nb.dispatchEvent(new DragEvent('drop'));";
    expect(lint(two, [entry(2)])).toEqual([]);
    // Another file's entry allows nothing here.
    expect(lint(two, [entry(2)], 'web_y.spec.ts')).toHaveLength(2);
    // One more than allowed: every site of the kind is named.
    expect(lint(two, [entry(1)])).toHaveLength(2);
    // An entry that counts more than the file has is stale.
    expect(lint(two, [entry(3)])).toEqual([expect.stringMatching(/lower the entry/)]);
  });
});

/**
 * The e2e files the repo keeps: what git tracks or would add under web/e2e. Scratch files (an
 * agent's zz_* probes, web/.gitignore) are not specs and are never committed, so they are not
 * judged; a new spec not yet added to git is.
 */
function keptFiles(dir: string): string[] {
  const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', '.'], {
    cwd: dir,
    encoding: 'utf8',
  });
  return listed.split('\n').filter((f) => f.endsWith('.ts') && !f.includes('/'));
}

describe('web/e2e', () => {
  const dir = join(__dirname, '..', 'e2e');
  const files = keptFiles(dir);
  const entries = allowList as Entry[];

  it('judges every e2e file the repo keeps, and no scratch file', () => {
    const all = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('harness.ts');
    expect(files).toContain('web_journeys.spec.ts');
    // Only what web/.gitignore names as scratch is left out.
    for (const f of all.filter((name) => !files.includes(name))) expect(f, f).toMatch(/^zz_/);
  });

  it('lists each exception once, for a file that exists, with its reason', () => {
    for (const e of entries) {
      expect(files, e.file).toContain(e.file);
      expect(e.why.length, `${e.file} ${e.kind}`).toBeGreaterThan(20);
      expect(e.count).toBeGreaterThan(0);
    }
    const keys = entries.map((e) => `${e.file} ${e.kind}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // One test a file: each parses one file, so none outgrows a unit test's time on a loaded
  // machine (one test over all ~80 files took 7 s with other suites running), and a failure
  // names its file.
  it.each(files)('%s builds no paste, drop or input event by hand outside the list', (file) => {
    const source = readFileSync(join(dir, file), 'utf8');
    const offenders = verify(source, entries, file).map(
      (m) => `${file}:${m.line} ${m.message.split(':')[0]}`,
    );
    expect(offenders).toEqual([]);
  });
});

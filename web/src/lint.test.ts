// The string rule (WP-10.3) catches JSX text and user-visible attributes, not class names.
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import noUiLiterals from '../eslint-rules/no-ui-literals.js';

const linter = new Linter({ configType: 'flat' });
const config = [
  {
    files: ['**/*.tsx'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { saver: { rules: { 'no-ui-literals': noUiLiterals } } },
    rules: { 'saver/no-ui-literals': 'error' as const },
  },
];
const lint = (code: string) => linter.verify(code, config, 'x.tsx').map((m) => m.message);

describe('no-ui-literals', () => {
  it('flags text, string expressions and visible attributes', () => {
    expect(lint('const a = <p>Saved</p>;')).toHaveLength(1);
    expect(lint("const a = <p>{'Saved'}</p>;")).toHaveLength(1);
    expect(lint('const a = <button aria-label="Close" />;')).toHaveLength(1);
    expect(lint("const a = <img alt={'Cover'} />;")).toHaveLength(1);
    expect(lint('const a = <input placeholder={`Search`} />;')).toHaveLength(1);
  });
  it('allows the catalog, class names, symbols and data attributes', () => {
    expect(
      lint('const a = <p className="flex gap-2" data-slot="card">{t(\'saved\')}</p>;'),
    ).toEqual([]);
    expect(lint('const a = <p>{count} · {n}</p>;')).toEqual([]);
    expect(lint("const a = <button aria-label={t('close')} />;")).toEqual([]);
  });
});

// ADR-0018 §1: one module owns the collection tree. A collection's `parent_id` is read in
// core/hierarchy.ts, written by core/organize.ts, and stored by data/; everyone else asks the
// hierarchy. (core/page/ and the page editor's `parent_id` is a page block's container.)
describe('collection parent_id', () => {
  it('is read only through core/hierarchy.ts', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(__dirname);
    const allowed = [
      /^core\/hierarchy\.ts$/,
      /^core\/organize\.ts$/,
      /^data\//,
      /^core\/page\//,
      /^ui\/page\/(board|editor|dnd)\//,
      /^test\//,
      /test_shell\.tsx$/,
    ];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const rel = relative(root, path);
          if (allowed.some((r) => r.test(rel))) continue;
          if (/\bparent_id\b/.test(readFileSync(path, 'utf8').replace(/\/\/.*$/gm, '')))
            offenders.push(rel);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

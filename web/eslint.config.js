import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import noUiLiterals from './eslint-rules/no-ui-literals.js';
import realGestures from './eslint-rules/real-gestures.js';
import syntheticGestures from './e2e/synthetic-gestures.json' with { type: 'json' };

const saver = { rules: { 'no-ui-literals': noUiLiterals, 'real-gestures': realGestures } };

/**
 * What git ignores here (.gitignore) is not linted: builds, and scratch e2e files (e2e/zz_*), which
 * are an agent's probes and never committed. A pattern with no inner slash matches at any depth,
 * as in git.
 */
const gitIgnored = readFileSync(join(import.meta.dirname, '.gitignore'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'))
  .map((p) => (p.replace(/\/$/, '').includes('/') ? p.replace(/^\//, '') : `**/${p}`));

export default defineConfig(
  globalIgnores(gitIgnored),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx'],
    plugins: { saver },
    rules: { 'saver/no-ui-literals': 'error' },
  },
  // e2e specs perform gestures (round 2, 2026-11-29); the exceptions and their reasons are in
  // e2e/synthetic-gestures.json. src/e2e_gestures.test.ts runs the same rule in `make test-web`.
  {
    files: ['e2e/**/*.ts'],
    plugins: { saver },
    rules: { 'saver/real-gestures': ['error', { allow: syntheticGestures }] },
  },
);

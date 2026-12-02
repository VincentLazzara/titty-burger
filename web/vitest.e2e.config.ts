import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['e2e/**/*.spec.ts'],
    // Tools, not tests: run only when asked (SEED=1 / LOOK=1).
    exclude: [
      ...(process.env.SEED ? [] : ['e2e/seed-dev.spec.ts']),
      ...(process.env.LOOK ? [] : ['e2e/look-prod-copy.spec.ts']),
    ],
    // One build of the library for the whole run, not one per spec file (round 2, 2026-11-29).
    globalSetup: ['e2e/global_setup.ts'],
    passWithNoTests: true,
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});

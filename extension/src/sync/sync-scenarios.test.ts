// vitest:sync-scenarios (WP-0.9): the TypeScript driver runs every scenario in
// tools/fixtures/sync-scenarios against the local stack (`supabase start`), with one
// fake-indexeddb factory per simulated install. A scenario whose `drivers` (schema.json) leaves
// out typescript is not run here.
import { describe, it } from 'vitest';
import { Runner, loadScenario, scenarioIds } from './testing/runner';
import { TestStack } from './testing/stack';

const stack = new TestStack();

function runsHere(id: string): boolean {
  const { drivers } = loadScenario(id) as { drivers?: string[] };
  return drivers === undefined || drivers.includes('typescript');
}

describe('sync scenarios (TypeScript driver)', () => {
  it.each(scenarioIds().filter(runsHere))(
    '%s',
    async (id) => {
      await new Runner(stack, loadScenario(id)).run();
    },
    120_000,
  );
});

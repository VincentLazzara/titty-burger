// vitest:status (WP-0.9): every case in tools/fixtures/status-cases.json.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deriveStatus, type ItemStatus, type StatusInput } from './status';

const fixture = JSON.parse(
  readFileSync(new URL('../../tools/fixtures/status-cases.json', import.meta.url), 'utf8'),
) as { cases: { name: string; input: StatusInput; expect: ItemStatus }[] };

describe('status derivation', () => {
  it('has cases', () => expect(fixture.cases.length).toBeGreaterThan(30));
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(deriveStatus(c.input)).toEqual(c.expect);
  });
});

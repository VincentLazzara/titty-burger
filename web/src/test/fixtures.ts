// Reads the shared fixtures of tools/fixtures (WP-10.2) the way SaverCore's WebFixtureTests reads
// them: refs become UUIDv5(id_namespace, ref), {"$ref": name} becomes that id, and server rows
// get their missing columns. Test code only.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Row } from '@saver/extension/sync/merge';
import { tagNorm, uuidV5 } from '@saver/extension/sync/tags';

export const FIXTURES = fileURLToPath(new URL('../../../tools/fixtures/', import.meta.url));

export function readFixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(readFileSync(FIXTURES + name, 'utf8')) as T;
}

/** UPDATE_FIXTURES=1 writes the values the port computes into the expectations (then Swift checks). */
export const updating = process.env.UPDATE_FIXTURES === '1';

export function writeFixture(name: string, value: unknown): void {
  writeFileSync(FIXTURES + name, `${JSON.stringify(value, null, 2)}\n`);
}

export interface SeedRow {
  entity: string;
  ref: string;
  fields: Record<string, unknown>;
}

export class Refs {
  private readonly names = new Map<string, string>();
  constructor(readonly namespace: string) {}

  id(ref: string): string {
    const id = uuidV5(this.namespace, ref);
    this.names.set(id, ref);
    return id;
  }

  ref(id: string): string {
    return this.names.get(id) ?? id;
  }

  /** Replaces every {"$ref": name} in a JSON value. */
  resolve<T>(value: T): T {
    if (Array.isArray(value)) return value.map((v) => this.resolve(v)) as T;
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (typeof obj.$ref === 'string' && Object.keys(obj).length === 1)
        return this.id(obj.$ref) as T;
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, this.resolve(v)])) as T;
    }
    return value;
  }
}

/** A seed row as the server would send it. */
export function serverRow(
  refs: Refs,
  seed: SeedRow,
  defaults: Record<string, unknown> = {},
): { entity: string; row: Row } {
  const fields = refs.resolve(seed.fields);
  const created = (fields.created_at as string | undefined) ?? (defaults.created_at as string);
  const row: Row = {
    id: refs.id(seed.ref),
    seq: (defaults.seq as number | undefined) ?? 1,
    created_at: created,
    updated_at: created,
    deleted_at: null,
    field_versions: {},
    ...fields,
  };
  if (seed.entity === 'items') {
    row.captured_by ??= 'mac';
    row.favorite ??= false;
    row.archived ??= false;
    row.conflict ??= false;
  }
  if (seed.entity === 'item_tags') {
    row.tag_norm ??= tagNorm(row.tag as string);
    row.source ??= 'user';
    row.added_at ??= created;
  }
  if (seed.entity === 'item_collections') row.added_at ??= created;
  return { entity: seed.entity, row };
}

// Reads web/src for the source audits (tests only: it uses node:fs).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Every source file under web/src with the given extensions, tests left out, as src-relative paths. */
export function sourceFiles(exts: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (exts.some((e) => entry.name.endsWith(e)) && !/\.test\.tsx?$/.test(entry.name))
        out.push(relative(SRC, path).split('\\').join('/'));
    }
  };
  walk(SRC);
  return out.sort();
}

export function readSource(path: string): string {
  return readFileSync(join(SRC, path), 'utf8');
}

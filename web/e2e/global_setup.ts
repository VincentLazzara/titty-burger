// One build of the web library for a whole e2e run (round 2, 2026-11-29). Vitest gives each spec
// file its own modules, so harness.ts's "built" flag started false in every file and the library
// was built again for each one: about 60 builds a run, and with other agents editing the tree, the
// later files tested other code than the earlier ones. The build happens here once, before any
// file; the files then skip theirs (SKIP_BUILD=1 reaches the workers). Test code only.
//
// And one writer at a time on the prod copy (p1-prodcopy, 2026-12-01; prod_lock.ts): a run that
// writes it (JOURNEYS_PROD=1, or a probe that declares PROD_WRITE=1) takes .prod-copy/LOCK here,
// before the build, and lets go when the run ends; a LOOK=1 run takes a LOOK=1 place. Either is
// refused while the other side has the copy. While the copy exists, every run reads it at the
// start and the end: a write run fails if it purged an item or deleted a line the copy held, a
// LOOK=1 run fails if the copy changed under it, and a run that declared nothing fails if it wrote
// the copy. writes.log says who wrote.
import { buildWeb } from './harness';
import { copyDir, copyReader, holdProdCopy } from './prod_lock';

export default async function setup(): Promise<() => Promise<void>> {
  const env = process.env;
  const teardown = await holdProdCopy({
    env,
    reader: copyReader(copyDir(env), env),
    cmd: process.argv.slice(2).join(' '),
    warn: (line) => console.error(line),
  });
  // The prod copy's screenshots and the dev seed build nothing (LOOK=1, SEED=1).
  if (env.SKIP_BUILD === '1' || env.LOOK || env.SEED) return teardown;
  try {
    buildWeb();
  } catch (e) {
    await teardown().catch(() => undefined);
    throw e;
  }
  env.SKIP_BUILD = '1';
  return teardown;
}

// `pnpm --filter @saver/web seed`: makes a test account with a seeded library on the local stack
// and writes its sign-in to $SEED_OUT (default seeded-account.txt, git-ignored), for looking at the web library in a browser. Not part of the suite.
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { seedLibrary, seedLots } from './seed';

it('seeds a library', async () => {
  const { user, account } = await seedLibrary(undefined, `web-dev-${Date.now()}`);
  await seedLots(account);
  const out = `${user.email}\n${user.password}\nattention: ${JSON.stringify((await account.store.outbox({ paused: true })).map((o) => [o.entity, o.paused, o.detail]))}\n`;
  writeFileSync(process.env.SEED_OUT ?? 'seeded-account.txt', out);
}, 120_000);

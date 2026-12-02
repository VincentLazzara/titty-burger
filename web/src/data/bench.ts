// "Make Bench project" in a signed-in tab (WP-10.69): core/bench.ts with this browser's network and
// the session's token, as the preview queue reaches link-preview.
import type { Account } from '@saver/extension/sync/engine';
import { benchUrl, type BenchDeps } from '@/core/bench';

export function browserBench(account: Account): BenchDeps {
  return {
    base: benchUrl(),
    fetch: (input, init) => fetch(input, init),
    token: async (refresh) =>
      (await account.sessionState()) === 'valid'
        ? account.tokens.accessToken(account.userId, refresh ? { refresh } : {})
        : null,
  };
}

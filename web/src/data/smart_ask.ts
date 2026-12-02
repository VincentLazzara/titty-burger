// The assistant-rule endpoint in a signed-in tab (WP-10.55): core/smart_ask.ts with this browser's
// network and the session's token, as the preview queue reaches link-preview.
import type { Account } from '@saver/extension/sync/engine';
import type { AskDeps } from '@/core/smart_ask';

export function browserRuleAsker(account: Account): AskDeps {
  return {
    endpoint: `${account.env.supabaseUrl}/functions/v1/assistant-rule`,
    anonKey: account.env.anonKey,
    fetch: (input, init) => fetch(input, init),
    token: async (refresh) =>
      (await account.sessionState()) === 'valid'
        ? account.tokens.accessToken(account.userId, refresh ? { refresh } : {})
        : null,
  };
}

// What an organize action that failed tells the user.
import { MAX_COLLECTION_DEPTH } from '@/core/hierarchy';
import { OrganizeError } from '@/core/organize';
import { t } from '@/messages/t';

export function organizeMessage(error: unknown): string {
  if (error instanceof OrganizeError)
    return t(`organize.error.${error.code}`, { max: MAX_COLLECTION_DEPTH });
  return t('organize.error.other', {
    reason: error instanceof Error ? error.message : String(error),
  });
}

/** Runs an action and reports its outcome in the toast line. */
export async function act(
  notify: (m: string, tone?: 'info' | 'error') => void,
  fn: () => Promise<unknown>,
  done?: string,
) {
  try {
    await fn();
    if (done) notify(done);
    return true;
  } catch (e) {
    notify(organizeMessage(e), 'error');
    return false;
  }
}

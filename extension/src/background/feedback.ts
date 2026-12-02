// Save feedback: the HUD in the tab's top frame (content/hud), in order of the calls. Where
// content scripts cannot run (addons.mozilla.org, the PDF viewer, Reader View) the save still
// happens and the toolbar badge of that tab shows the result, with the destination in its title.
import type { HudState } from '../acquire/capture';

const HUD_SCRIPT = '/content/hud.js';
const SAVED_BADGE_MS = 8_000;
const FAILED_BADGE_MS = 30_000;

/** The browser APIs that feedback uses (a stub in tests). */
export interface FeedbackApi {
  scripting: Pick<typeof browser.scripting, 'executeScript'>;
  action: Pick<typeof browser.action, 'setBadgeText' | 'setBadgeBackgroundColor' | 'setTitle'>;
  i18n: Pick<typeof browser.i18n, 'getMessage'>;
}

export class Feedback {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(private readonly api: FeedbackApi = browser) {}

  /** Shows a state; false when the HUD could not run and the badge was used. */
  show(tabId: number, state: HudState): Promise<boolean> {
    const run = this.queue.then(async () => {
      if (await this.hud(tabId, state)) return true;
      await this.badge(tabId, state).catch(() => undefined);
      return false;
    });
    this.queue = run;
    return run;
  }

  private async hud(tabId: number, state: HudState): Promise<boolean> {
    try {
      await this.api.scripting.executeScript({ target: { tabId }, files: [HUD_SCRIPT] });
      await this.api.scripting.executeScript({
        target: { tabId },
        args: [state],
        func: (s: unknown) => {
          (globalThis as unknown as { saverHud?: { show(s: unknown): void } }).saverHud?.show(s);
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  private async badge(tabId: number, state: HudState): Promise<void> {
    const { action, i18n } = this.api;
    const t = (key: string, ...subs: string[]) => i18n.getMessage(key, subs) || key;
    if (state.phase === 'saving') {
      await action.setBadgeText({ tabId, text: '…' });
      return;
    }
    const saved = state.phase === 'saved';
    const name = state.saved?.collection?.name;
    await action.setBadgeText({ tabId, text: saved ? '✓' : '!' });
    await action.setBadgeBackgroundColor({ tabId, color: saved ? '#34c759' : '#ff9f0a' });
    await action.setTitle({
      tabId,
      title: saved ? (name ? t('badgeSavedTo', name) : t('badgeSavedInbox')) : t('badgeFailed'),
    });
    const old = this.timers.get(tabId);
    if (old !== undefined) clearTimeout(old);
    this.timers.set(
      tabId,
      setTimeout(
        () => {
          this.timers.delete(tabId);
          void action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
          void action.setTitle({ tabId, title: null }).catch(() => undefined);
        },
        saved ? SAVED_BADGE_MS : FAILED_BADGE_MS,
      ),
    );
  }
}

// vitest:note_saver (round 2 review, 2026-11-29): as the page goes, the note's typing not stored
// yet is kept (ui/page/editor/typing_rescue.ts). The saver says what that is: the text waiting,
// the text a save is still writing, or one whose save failed; and what it handed to save lately,
// which a save may have stored.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteSaver } from './note_saver';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('what the note saver has not stored', () => {
  it('is the waiting text, then the one being written, then nothing once it landed', async () => {
    let land: (ok: boolean) => void = () => undefined;
    const saver = new NoteSaver(
      () => new Promise<boolean>((r) => (land = r)),
      () => undefined,
    );
    expect(saver.unsaved()).toBeNull();
    saver.change('socks');
    saver.change('socks, chargers');
    expect(saver.unsaved()).toBe('socks, chargers');
    expect(saver.sent).toEqual([]);
    vi.advanceTimersByTime(450);
    // Being written: not known to be stored.
    expect(saver.unsaved()).toBe('socks, chargers');
    expect(saver.sent).toEqual(['socks, chargers']);
    land(true);
    await vi.runAllTimersAsync();
    expect(saver.unsaved()).toBeNull();
  });

  it('is the text whose save failed, until a newer one is typed', async () => {
    const saver = new NoteSaver(
      () => Promise.resolve(false),
      () => undefined,
    );
    saver.change('camera');
    await saver.flush();
    expect(saver.unsaved()).toBe('camera');
    saver.change('camera bag');
    expect(saver.unsaved()).toBe('camera bag');
  });
});

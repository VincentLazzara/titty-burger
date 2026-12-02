// Saves capture inputs into Home or a collection and says what happened (R-51, 07 §4.10): the
// toast comes only after the local commit ("Saved 3 items"); what was not saved is named, with
// Retry. Shared by the capture bar and the window-wide paste and drop (which also offer Undo).
// Every toast names the place (AU-8): the collection, or Home for what is in no collection (a
// paste on Images or Auctions lands on Home, not on the page it was made on), and offers the way
// there: Open for one item, Show for several (a paste or drop keeps Undo, and its page shows what
// it saved instead). The way there ends a search that is on, as the sidebar's places do.
import { useCallback, useContext, useMemo } from 'react';
import { Capture, type CaptureInput, type CaptureResult } from '@/data/capture';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { offerUndo } from '@/ui/library/undo';
import { requestReveal } from '@/ui/page/reveal';
import { formatRoute, homeRoute, parseRoute } from '@/ui/route';
import { SearchContext } from '@/ui/search/context';

/**
 * Shows what a capture saved (a toast's Open or Show, AU-8): its place, the collection or Home
 * (where an item in no collection shows, newest first, with no Home filter hiding it), with the
 * item open when there is one. Under it, a collection's page shows the tab its cards are on, at
 * the cards (ui/page/reveal.ts).
 */
export function showSaved(collectionId: string | null, itemIds: readonly string[]): void {
  const place = collectionId ? parseRoute(`#/c/${encodeURIComponent(collectionId)}`) : homeRoute();
  if (collectionId && itemIds.length) requestReveal({ collectionId, itemIds: [...itemIds] });
  location.hash = formatRoute({ ...place, item: itemIds.length === 1 ? itemIds[0] : null });
}

export type ShowSaved = (collectionId: string | null, itemIds: readonly string[]) => void;

/**
 * showSaved, after ending the search that is on (round 2 review: ⌘K "tram", a note saved, then
 * Open: the note opened, and under it the main area still showed the search's results). The
 * route alone can't end it: an item opened from the results keeps the search under it.
 */
export function useShowSaved(): ShowSaved {
  const clear = useContext(SearchContext)?.clear;
  return useCallback(
    (collectionId, itemIds) => {
      clear?.();
      showSaved(collectionId, itemIds);
    },
    [clear],
  );
}

/** A toast's way to what was saved: Open for one item, Show for several. */
export function savedAction(show: ShowSaved, collectionId: string | null, itemIds: string[]) {
  return {
    label: t(itemIds.length === 1 ? 'capture.open' : 'capture.show'),
    run: () => show(collectionId, itemIds),
  };
}

/** The toast after a batch: what was saved and where, then what was not. */
export function captureMessages(
  result: CaptureResult,
  where: string | null,
  online: boolean,
): { saved: string | null; failed: string | null } {
  const count = result.saved.length;
  let saved: string | null = null;
  if (count) {
    saved = t('capture.savedIn', { count, name: where ?? t('nav.home') });
    if (!online) saved = `${saved}. ${t('capture.offline')}`;
  }
  let failed: string | null = null;
  const f = result.failed;
  if (f.length === 1) {
    const key =
      f[0].reason === 'too_large'
        ? 'capture.tooLarge'
        : f[0].reason === 'video_too_large'
          ? 'capture.videoTooLarge'
          : f[0].reason === 'unreadable'
            ? 'capture.unreadable'
            : 'capture.notSaved';
    failed = t(key, { count: 1, name: f[0].name });
  } else if (f.length > 1) {
    failed = t('capture.notSaved', { count: f.length });
  }
  return { saved, failed };
}

export function useCapture(collectionId: string | null) {
  const { account, library, notify, online, organize } = useApp();
  const show = useShowSaved();
  const searching = useContext(SearchContext)?.active ?? false;
  const capture = useMemo(() => new Capture(account), [account]);
  const where = collectionId
    ? ((library.index.collectionById.get(collectionId)?.name as string | undefined) ?? null)
    : null;

  const run = useCallback(
    async (
      inputs: CaptureInput[],
      opts: { quiet?: boolean; undoable?: boolean } = {},
    ): Promise<CaptureResult> => {
      const result = await capture.save(inputs, collectionId);
      const { saved, failed } = captureMessages(result, where, online);
      if (saved && !opts.quiet && opts.undoable) {
        // A one-shot capture (a paste or drop on the window) offers Undo, in the toast and on ⌘Z:
        // what it saved goes to Trash, and Redo brings it back.
        const ids = result.saved;
        offerUndo(notify, {
          message: saved,
          key: 'capture',
          undo: () => organize.moveToTrash(ids),
          redo: () => organize.restoreFromTrash(ids),
        });
        // Made on the collection's page: the page shows them, on the tab its cards are on.
        if (collectionId && !searching) requestReveal({ collectionId, itemIds: ids });
      } else if (saved && !opts.quiet)
        notify(saved, { key: 'capture', action: savedAction(show, collectionId, result.saved) });
      if (failed) {
        const retryable = result.failed.filter((x) => x.reason === 'error').map((x) => x.input);
        notify(failed, {
          tone: 'error',
          key: 'capture-failed',
          action: retryable.length
            ? { label: t('capture.retry'), run: () => void run(retryable) }
            : undefined,
        });
      }
      return result;
    },
    [capture, collectionId, where, online, notify, organize, show, searching],
  );

  return { run, where };
}

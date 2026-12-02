// "Refresh preview" for a saved website (WP-10.12): the overlay's preview line and the action
// row's More menu ask the same lookup. While it runs, or offline, it is unavailable (never
// `disabled`: the line's button keeps focus); the outcome is said in a toast.
import type { Row } from '@saver/extension/sync/merge';
import { useState } from 'react';
import { previewNote, wantsPreview, type PreviewNote, type RefreshOutcome } from '@/core/previews';
import { usePreviews, usePreviewState } from '@/data/previews';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';

const OUTCOME: Record<RefreshOutcome, { key: string; tone: 'info' | 'error' } | null> = {
  updated: { key: 'preview.updated', tone: 'info' },
  unchanged: { key: 'preview.unchanged', tone: 'info' },
  none: { key: 'preview.none', tone: 'info' },
  failed: { key: 'preview.failed', tone: 'error' },
  refused: { key: 'preview.refused', tone: 'info' },
  offline: { key: 'preview.offline', tone: 'error' },
  unavailable: null,
};

export interface PreviewRefresh {
  /** This item has a preview to look up, in a tab with the queue. */
  offered: boolean;
  /** The quiet line's note: running, refused, retrying, none; null when there is nothing to say. */
  note: PreviewNote | null;
  running: boolean;
  /** Running or offline: pressing asks nothing. */
  unavailable: boolean;
  online: boolean;
  refresh(): Promise<void>;
}

export function usePreviewRefresh(item: Row): PreviewRefresh {
  const { library, notify, online } = useApp();
  const previews = usePreviews();
  const state = usePreviewState(item.id);
  const [asked, setAsked] = useState(false);
  const offered = previews !== null && wantsPreview(item);
  const running = asked || state?.kind === 'running';
  const note: PreviewNote | null = !offered
    ? null
    : running
      ? 'running'
      : previewNote(item, library.assets.get(item.id), state);
  const unavailable = running || !online;
  const refresh = async () => {
    if (!previews || unavailable) return;
    setAsked(true);
    try {
      const outcome = await previews.refresh(item.id);
      const said = OUTCOME[outcome];
      if (said) notify(t(said.key), said.tone);
    } catch {
      notify(t('preview.failed'), 'error');
    } finally {
      setAsked(false);
    }
  };
  return { offered, note, running, unavailable, online, refresh };
}

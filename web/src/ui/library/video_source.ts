// Where a stored video plays from (WP-10.60): a Storage signed URL, streamed by the browser with
// Range requests (never through the display cache, so a video never fills the LRU that pictures
// share); before its upload, the bytes this browser holds (the overlay only: a card previews an
// uploaded video alone). A signed URL lasts an hour: a media
// error signs it again, once, and the player picks up where it was.
import type { Bucket } from '@saver/extension/blob/blobstore';
import type { Row } from '@saver/extension/sync/merge';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/ui/app/context';

export interface VideoSource {
  /** The address to play, or null while it is on its way (or there is none). */
  src: string | null;
  /** The bytes are this browser's own copy (not uploaded yet). */
  local: boolean;
  /** Nothing to play: no copy here and no upload, or the server refused it. */
  failed: boolean;
  /** Signs the URL again after a media error; false when that cannot help (it just did). */
  retry(): boolean;
}

interface State {
  key: string;
  src: string | null;
  local: boolean;
  failed: boolean;
  /** When the URL was last signed again after an error (ms), 0 for never. */
  retried: number;
}

/** A second media error this soon after signing again is not the URL's age. */
const RETRY_GAP_MS = 30_000;

/**
 * This browser's copy of a video not uploaded yet, as one blob: URL per asset while anything
 * plays it: the bytes are read and wrapped once (no copy of the view), and the URL is revoked
 * when the last player lets go.
 */
const locals = new Map<string, { url: Promise<string | null>; refs: number }>();

function localUrl(
  store: { getBytes(id: string): Promise<Uint8Array | null> },
  id: string,
  mime: string,
): Promise<string | null> {
  let entry = locals.get(id);
  if (!entry) {
    const url = store
      .getBytes(id)
      .then((bytes) =>
        bytes
          ? URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }))
          : null,
      )
      .catch(() => null);
    entry = { url, refs: 0 };
    locals.set(id, entry);
  }
  entry.refs += 1;
  return entry.url;
}

function releaseLocal(id: string): void {
  const entry = locals.get(id);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  locals.delete(id);
  void entry.url.then((url) => url && URL.revokeObjectURL(url));
}

const keyOf = (asset: Row | null) =>
  asset ? `${String(asset.id)}:${String(asset.state)}:${String(asset.storage_path)}` : '';

/** The address of `asset` (a video original) while `enabled`. */
export function useVideoSource(asset: Row | null, enabled = true): VideoSource {
  const { account } = useApp();
  const key = keyOf(asset);
  const [state, setState] = useState<State>({
    key: '',
    src: null,
    local: false,
    failed: false,
    retried: 0,
  });
  const [refresh, setRefresh] = useState(0);
  const uploaded = asset?.state === 'uploaded';
  useEffect(() => {
    if (!asset || !enabled) return;
    let alive = true;
    let held: string | null = null;
    const done = (s: Omit<State, 'key' | 'retried'>) =>
      alive && setState((p) => ({ ...s, key, retried: p.key === key ? p.retried : 0 }));
    if (uploaded) {
      account.blobs
        .signedUrl(
          { bucket: asset.bucket as Bucket, storage_path: asset.storage_path as string },
          refresh > 0,
        )
        .then((src) => done({ src, local: false, failed: false }))
        .catch(() => done({ src: null, local: false, failed: true }));
    } else {
      const id = String(asset.id);
      held = id;
      localUrl(account.store, id, (asset.mime as string) || 'video/mp4')
        .then((src) =>
          done(
            src ? { src, local: true, failed: false } : { src: null, local: false, failed: true },
          ),
        )
        .catch(() => done({ src: null, local: false, failed: true }));
    }
    return () => {
      alive = false;
      if (held) releaseLocal(held);
    };
    // `asset` is read through `key`: a new row object for the same file signs nothing again.
  }, [account, key, uploaded, enabled, refresh]);
  const current = state.key === key;
  const retry = useCallback((): boolean => {
    const now = Date.now();
    if (!uploaded || !current || (state.retried && now - state.retried < RETRY_GAP_MS)) {
      if (current) setState((p) => ({ ...p, failed: true }));
      return false;
    }
    setState((p) => ({ ...p, src: null, retried: now }));
    setRefresh((n) => n + 1);
    return true;
  }, [uploaded, current, state.retried]);
  if (!asset || !enabled || !current) return { src: null, local: false, failed: false, retry };
  return { src: state.src, local: state.local, failed: state.failed, retry };
}

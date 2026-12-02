// Status derivation (docs/dev-plan/02 §12, "Status derivation"). One pure function; cases in
// tools/fixtures/status-cases.json. SaverCore and tools/syncsim/status.py implement the same rules.

export type SyncStatus = 'needs_attention' | 'waiting' | 'syncing' | 'saved_here' | 'synced';
export type ContentStatus = 'missing' | 'arriving' | 'not_downloaded' | 'complete_here';
export type ServerState = 'pending_upload' | 'uploaded' | 'failed';

export interface StatusAsset {
  id: string;
  role: string;
  server_state: ServerState;
  origin_here: boolean;
  local: boolean;
  uploading?: boolean;
  /** assets.mime; a stored video's file is video/* or audio/* (ADR-0020). */
  mime?: string | null;
  /** assets.deleted_at; null or absent when live. */
  deleted_at?: string | null;
}

export interface StatusInput {
  type: string;
  cover_asset_id?: string | null;
  outbox: { pending: number; in_flight: number; paused_error: string | null };
  network: 'online' | 'offline';
  session: 'valid' | 'expired' | 'none';
  assets: StatusAsset[];
  reading: string | null;
}

export interface ItemStatus {
  sync: SyncStatus;
  content: ContentStatus;
  available_offline: boolean;
}

/** Articles and videos, and a bookmark made available for reading (it has a reading state). */
function reads(item: StatusInput): boolean {
  return (
    item.type === 'article' ||
    item.type === 'video' ||
    (item.type === 'bookmark' && item.reading != null)
  );
}

/** Live originals with a video/* or audio/* mime: a stored video's file (ADR-0020). */
function mediaOriginals(item: StatusInput): StatusAsset[] {
  return item.assets.filter(
    (a) =>
      a.role === 'original' &&
      a.deleted_at == null &&
      (a.mime?.startsWith('video/') === true || a.mime?.startsWith('audio/') === true),
  );
}

/** A video whose file is stored (ADR-0020). A linked video has no such original. */
export function storedVideo(item: StatusInput): boolean {
  return item.type === 'video' && mediaOriginals(item).length > 0;
}

/** The required assets, and the number of required roles that have no asset row yet. */
export function requiredAssets(item: StatusInput): { required: StatusAsset[]; missing: number } {
  const byRole = (role: string) => item.assets.filter((a) => a.role === role);
  let slots: StatusAsset[][] = [];
  switch (item.type) {
    case 'image': {
      const original = byRole('original');
      slots = [original.length ? original : byRole('screenshot'), byRole('thumbnail')];
      break;
    }
    case 'snip':
      slots = [byRole('screenshot'), byRole('thumbnail')];
      break;
    case 'file':
      slots = [byRole('original')];
      break;
    case 'video':
      if (storedVideo(item)) {
        // The file, its poster when it has one (a thumbnail, else a fallback screenshot), plus the
        // transcript once available.
        const thumbnails = byRole('thumbnail');
        const poster = thumbnails.length ? thumbnails : byRole('screenshot');
        slots = [mediaOriginals(item)];
        if (poster.length) slots.push(poster);
        if (item.reading === 'available') slots.push(byRole('transcript'));
        break;
      }
      slots = item.reading === 'available' ? [byRole('transcript')] : [];
      break;
    case 'product':
    case 'auction':
      if (item.cover_asset_id != null) {
        slots = [item.assets.filter((a) => a.id === item.cover_asset_id), byRole('thumbnail')];
      }
      break;
    default:
      if (reads(item) && item.reading === 'available') {
        slots = [byRole('article_html'), ...byRole('article_image').map((a) => [a])];
      }
  }
  return { required: slots.flat(), missing: slots.filter((s) => s.length === 0).length };
}

export function deriveStatus(item: StatusInput): ItemStatus {
  const { required, missing } = requiredAssets(item);
  const pendingOps = item.outbox.pending > 0;
  const inFlight = item.outbox.in_flight > 0 || required.some((a) => a.uploading);
  const ownUploads = required.some((a) => a.server_state === 'pending_upload' && a.origin_here);
  const pending = pendingOps || inFlight || ownUploads;
  const blocked = item.network === 'offline' || item.session !== 'valid';
  const failed = required.some((a) => a.server_state === 'failed');

  let sync: SyncStatus;
  if (item.outbox.paused_error || failed) sync = 'needs_attention';
  else if (pending && blocked) sync = 'waiting';
  else if (inFlight) sync = 'syncing';
  else if (pending) sync = 'saved_here';
  else sync = 'synced';

  let content: ContentStatus;
  if (failed) content = 'missing';
  else if (
    missing > 0 ||
    required.some((a) => a.server_state === 'pending_upload' && !a.origin_here)
  ) {
    content = 'arriving';
  } else if (required.some((a) => a.server_state === 'uploaded' && !a.local)) {
    content = 'not_downloaded';
  } else content = 'complete_here';

  const available_offline =
    content === 'complete_here' &&
    (storedVideo(item) || !reads(item) || item.reading === 'available');
  return { sync, content, available_offline };
}

/** The catalog key (`_locales/en/messages.json`) of the label for a sync status. */
export function syncLabelKey(status: ItemStatus): string {
  switch (status.sync) {
    case 'needs_attention':
      return 'statusNeedsAttention';
    case 'waiting':
      return 'statusWaiting';
    case 'syncing':
      return 'statusSyncing';
    case 'saved_here':
      return 'statusSavedHere';
    default:
      return status.available_offline ? 'statusAvailableOffline' : 'statusSynced';
  }
}

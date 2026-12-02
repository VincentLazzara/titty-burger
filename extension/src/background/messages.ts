// Messages between the options page or popup and the event page. Only the event page writes the
// account databases; pages ask it through runtime.sendMessage.
import type { ImageRequest } from '../acquire/capture';
import type { HudRequest } from '../content/hud/types';
import type { BookmarkRequest } from '../popup/bookmark';
import type { SaveForReadingRequest } from '../content/reading/save';
import type { SnipRequest } from '../content/snip/service';
import type { SaveNoteRequest } from '../panel/save';
import type { DropSaveRequest } from './drops';
import type { PickerRequest } from '../picker/types';
import type { Server } from './server';
import type { SessionState } from '../sync/engine';

export type Request =
  | { cmd: 'state' }
  | { cmd: 'signInPassword'; email: string; password: string }
  | { cmd: 'setServer'; server: Server | null }
  | { cmd: 'signedIn' }
  | { cmd: 'signOut' }
  | { cmd: 'syncNow' }
  | { cmd: 'recent'; limit: number }
  | { cmd: 'saveSettings'; fields: Record<string, unknown> }
  | { cmd: 'adoptUnassigned' }
  | { cmd: 'exportDiagnostics' }
  | SaveNoteRequest
  | DropSaveRequest
  | SaveForReadingRequest
  | BookmarkRequest
  | PickerRequest
  | ImageRequest
  | HudRequest
  | SnipRequest;

export interface Settings {
  hover_save_sites: Record<string, boolean> | null;
  min_image_px: number;
  default_collection_id: string | null;
  refresh_enabled: boolean;
}

export interface State {
  signedIn: boolean;
  email: string | null;
  userId: string | null;
  session: SessionState;
  /** upgrade_required or account_deleted. */
  stopped: string | null;
  online: boolean;
  pending: number;
  paused: number;
  unassigned: number;
  /** From sync_push, else from server_time (21: the clock warning). */
  clockSkewSeconds: number | null;
  lastError: string | null;
  lastSyncAt: string | null;
  /** The Supabase project in use (server.ts). */
  server: Server;
  settings: Settings;
  collections: { id: string; name: string }[];
}

export interface RecentItem {
  id: string;
  title: string | null;
  type: string;
  domain: string | null;
  /** Catalog key of the sync label. */
  statusKey: string;
  thumbnail: Uint8Array | null;
  thumbnailMime: string | null;
}

/** Sent by the event page after a sync, to open extension pages. */
export interface ChangedEvent {
  event: 'changed';
}

export function isChangedEvent(message: unknown): message is ChangedEvent {
  return (message as ChangedEvent | null)?.event === 'changed';
}

export type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

export function send<T>(request: Request): Promise<T> {
  return (browser.runtime.sendMessage(request) as Promise<Reply<T>>).then((reply) => {
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  });
}

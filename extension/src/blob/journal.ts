// Upload progress that outlives the event page. WP-0.9 backs UploadJournal with the account's
// IndexedDB database; tests use MemoryUploadJournal.

export interface UploadEntry {
  assetId: string;
  userId: string;
  bucket: string;
  path: string;
  size: number;
  /** `uploading`: the TUS upload may hold bytes. `transferred`: the object exists; verify next. */
  phase: 'uploading' | 'transferred';
  /** TUS upload URL (Location of the create call), null until created. */
  uploadUrl: string | null;
  /** Bytes the server confirmed. */
  offset: number;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
}

export interface UploadJournal {
  get(assetId: string): Promise<UploadEntry | undefined>;
  put(entry: UploadEntry): Promise<void>;
  delete(assetId: string): Promise<void>;
  list(): Promise<UploadEntry[]>;
}

/** Keeps entries as JSON text, so no object is shared between BlobStore instances. */
export class MemoryUploadJournal implements UploadJournal {
  private readonly rows = new Map<string, string>();

  async get(assetId: string) {
    const row = this.rows.get(assetId);
    return row === undefined ? undefined : (JSON.parse(row) as UploadEntry);
  }

  async put(entry: UploadEntry) {
    this.rows.set(entry.assetId, JSON.stringify(entry));
  }

  async delete(assetId: string) {
    this.rows.delete(assetId);
  }

  async list() {
    return [...this.rows.values()].map((row) => JSON.parse(row) as UploadEntry);
  }
}

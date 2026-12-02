// When the note editor saves (WP-10.5): a pause after typing saves what is on screen, a save in
// flight never brings back older text over newer typing, and closing or paging the overlay saves
// the edit that was still waiting.

export type SaveState = 'idle' | 'saving' | 'saved';

export class NoteSaver {
  private pending: string | null = null;
  private saving = 0;
  private failed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The text handed to save last, and the ones before it (oldest first, a few). */
  private last: string | null = null;
  private recent: string[] = [];

  constructor(
    private readonly save: (text: string) => Promise<boolean>,
    private readonly onState: (state: SaveState) => void,
    private readonly delay = 450,
  ) {}

  /**
   * True while the text on screen is not yet the item's saved note: typing waits, a save is in
   * flight, or the last save failed. The editor then keeps its text over the stored note.
   */
  get editing(): boolean {
    return this.pending !== null || this.saving > 0 || this.failed;
  }

  /**
   * The text on screen not known to be stored: waiting, being written, or its save failed; null
   * when there is none. As the page goes it is kept (ui/page/editor/typing_rescue.ts, round 2).
   */
  unsaved(): string | null {
    if (this.pending !== null) return this.pending;
    return this.saving > 0 || this.failed ? this.last : null;
  }

  /** What was handed to save lately, oldest first: a save of any of them may have landed. */
  get sent(): readonly string[] {
    return this.recent;
  }

  change(text: string): void {
    this.pending = text;
    this.failed = false;
    this.onState('saving');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /** Saves the waiting edit now. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.pending === null) return;
    const text = this.pending;
    this.pending = null;
    this.last = text;
    this.recent = [...this.recent.slice(-7), text];
    this.saving++;
    let ok: boolean;
    try {
      ok = await this.save(text);
    } finally {
      this.saving--;
    }
    if (this.pending !== null || this.saving > 0) return;
    this.failed = !ok;
    this.onState(ok ? 'saved' : 'idle');
  }
}

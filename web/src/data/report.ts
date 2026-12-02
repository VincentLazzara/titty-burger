// "Report a problem" (user, 2026-11-29: "Add quick bug note from saver, makes it easier than typing
// and pasting to claude"). A report is an ordinary note, so it syncs like any other and works
// offline: filed in the "Saver feedback" collection, tagged `bug`. The collection's id is the same
// on every device (uuidv5 of the user id), so two devices that save a first report before they sync
// make one collection; an older one is found by name in any letter case. Its body is Markdown: the user's text, the pasted pictures as the
// note's own `note_image` assets (the notebook's `![Photo](saver-asset:<id>)` lines, R-32), then a
// Context section the user did not type (reportMarkdown). Pictures are read and hashed before the
// transaction (an await on anything but IndexedDB ends it); then one transaction writes the
// collection, the note, its pictures and its tag, and its commit is what "Saved" means. Saving the
// same report again writes nothing (a retry never adds its pictures twice). Secrets (tokens, keys,
// and in what Saver adds, emails) are replaced before the body is written: a sign-in return in the
// address must not reach a synced note.
// tools/bugs.mjs prints the notes tagged `bug` and not `fixed` from the local stack.
import { assetRow, putAsset, type PreparedFile } from '@saver/extension/acquire/save';
import { sha256Hex } from '@saver/extension/blob/sha256';
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import { uuidV5 } from '@saver/extension/sync/tags';
import type { Organizer } from '@/core/organize';
import { ASSET_SCHEME } from '@/core/notes/markdown';
import { redact, type ConsoleEntry } from '@/lib/console_ring';
import { t } from '@/messages/t';
import { MAX_NOTE_IMAGE_BYTES, NoteAssetError } from '@/ui/notebook/assets';
import { IMAGE_ALT } from '@/ui/notebook/context';

export const REPORT_TAG = 'bug';

/** "Saver feedback"'s id: uuidv5(NS_FEEDBACK, `<user_id>:saver-feedback`), the web's only maker. */
export const NS_FEEDBACK = '03787bea-dfc7-434e-a77c-ffd224df3260';
export const feedbackId = (userId: string): string =>
  uuidV5(NS_FEEDBACK, `${userId}:saver-feedback`);

/** What the report says about where the user was; gathered when the sheet opens. */
export interface ReportContext {
  /** The location's hash ("#/" for Home). */
  route: string;
  /** The tab's title (R-11): the view's name. */
  page: string;
  collection: { id: string; name: string | null } | null;
  /** The item open in the overlay. */
  item: { id: string; title: string | null; type: string | null } | null;
  selected: string[];
  /** The search's chips and typing, when a search is shown. */
  search: string | null;
  viewport: { width: number; height: number; dpr: number };
  /** `shown`: the theme drawn; `setting`: the user's choice (light, dark, system). */
  theme: { shown: string; setting: string; preset: string };
  online: boolean;
  /** `bundle`: the entry script's file name, which changes with every production build. */
  build: { version: string; bundle: string | null; mode: string };
  userAgent: string;
  /** ISO time. */
  time: string;
  timeZone: string | null;
}

/** The build this tab runs: the version, the entry bundle's hashed name and the Vite mode. */
export function buildInfo(doc: Document = document): ReportContext['build'] {
  const src = doc.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  return {
    version: __APP_VERSION__,
    bundle: src ? (src.split('/').pop() ?? null) : null,
    mode: import.meta.env?.MODE ?? 'unknown',
  };
}

/** A code fence longer than any run of backticks in `text`. */
function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

const code = (s: string) => `\`${s.replaceAll('`', "'")}\``;

/** The note's body: the text, the pictures, then the Context section and the console. */
export function reportMarkdown(
  text: string,
  imageIds: readonly string[],
  ctx: ReportContext,
  logs: readonly ConsoleEntry[],
): string {
  const line = (key: string, value: string) => `- ${t(key)}: ${value}`;
  const lines = [line('report.md.page', ctx.page), line('report.md.route', code(ctx.route))];
  // A name the library has not read yet (the first sync) is left out; the id is always there.
  const named = (name: string | null, rest: string) => (name ? `${name} (${rest})` : `(${rest})`);
  if (ctx.collection)
    lines.push(line('report.md.collection', named(ctx.collection.name, code(ctx.collection.id))));
  if (ctx.item) {
    const kind = ctx.item.type ? `, ${ctx.item.type}` : '';
    lines.push(line('report.md.item', named(ctx.item.title, `${code(ctx.item.id)}${kind}`)));
  }
  lines.push(
    line(
      'report.md.selected',
      ctx.selected.length ? ctx.selected.map(code).join(', ') : t('report.md.none'),
    ),
  );
  if (ctx.search) lines.push(line('report.md.search', ctx.search));
  const { width, height, dpr } = ctx.viewport;
  lines.push(
    line('report.md.window', t('report.md.windowValue', { width, height, dpr })),
    line('report.md.theme', t('report.md.themeValue', ctx.theme)),
    line('report.md.online', t(ctx.online ? 'report.md.yes' : 'report.md.no')),
    line(
      'report.md.build',
      [ctx.build.version, ctx.build.bundle, ctx.build.mode].filter(Boolean).join(' · '),
    ),
    line('report.md.browser', ctx.userAgent),
    line('report.md.time', ctx.timeZone ? `${ctx.time} (${ctx.timeZone})` : ctx.time),
  );
  const parts = [redact(text.trim(), { emails: false })];
  for (const id of imageIds) parts.push(`![${IMAGE_ALT}](${ASSET_SCHEME}${id})`);
  parts.push(`## ${t('report.md.context')}`, redact(lines.join('\n')));
  if (logs.length) {
    const body = redact(logs.map((e) => `${e.at} ${e.level} ${e.text}`).join('\n'));
    const f = fence(body);
    parts.push(`### ${t('report.md.console', { count: logs.length })}`, `${f}text\n${body}\n${f}`);
  } else {
    parts.push(`- ${t('report.md.consoleNone')}`);
  }
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/** The pixel size of an image, when this browser can decode it. */
async function imageSize(blob: Blob): Promise<{ width: number | null; height: number | null }> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: null, height: null };
  }
}

/** Reads and hashes a pasted picture, as the notebook's do (too large, unreadable, not a picture). */
export async function prepareReportImage(file: Blob): Promise<PreparedFile> {
  if (!/^image\//i.test(file.type)) throw new NoteAssetError('not_image');
  if (file.size > MAX_NOTE_IMAGE_BYTES) throw new NoteAssetError('too_large');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new NoteAssetError('unreadable');
  }
  return { bytes, mime: file.type, sha256: await sha256Hex(bytes), ...(await imageSize(file)) };
}

/**
 * The live "Saver feedback": the one with this account's own id, else one named `name` in any
 * letter case (the oldest when there are several).
 */
export async function findFeedback(account: Account, name: string): Promise<string | null> {
  const own = await account.store.row('collections', feedbackId(account.userId));
  if (own && own.deleted_at == null && own.name != null) return own.id;
  const want = name.trim().toLowerCase();
  const match = (await account.store.rows('collections'))
    .filter(
      (c) =>
        c.deleted_at == null && typeof c.name === 'string' && c.name.trim().toLowerCase() === want,
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return match[0]?.id ?? null;
}

export interface ReportInput {
  /** The note's id (the draft's). */
  id: string;
  text: string;
  images: readonly PreparedFile[];
  context: ReportContext;
  logs: readonly ConsoleEntry[];
  /** "Saver feedback". */
  collectionName: string;
}

/**
 * Saves the report in one local transaction; resolves after the commit. `created` is false when
 * the note was already saved: nothing is written again.
 */
export async function saveReport(
  account: Account,
  organize: Organizer,
  input: ReportInput,
): Promise<{ itemId: string; collectionId: string | null; created: boolean }> {
  const imageIds = input.images.map(() => uuid7());
  const body = reportMarkdown(input.text, imageIds, input.context, input.logs);
  let collectionId: string | null = null;
  let created = false;
  await account.store.transaction(async () => {
    collectionId = await findFeedback(account, input.collectionName);
    if (await account.store.row('items', input.id)) return;
    if (!collectionId) {
      // The shared id, unless this device holds it deleted (the user removed the collection).
      const own = feedbackId(account.userId);
      const free = !(await account.store.row('collections', own));
      collectionId = await organize.createCollection(
        input.collectionName,
        null,
        free ? own : uuid7(),
      );
    }
    created = true;
    await organize.saveNoteDraft(input.id, body, collectionId);
    // The pictures after the note: an asset row names its item.
    for (const [i, image] of input.images.entries()) {
      await putAsset(
        account,
        imageIds[i],
        image,
        assetRow(account, input.id, 'note_image', 'page_local', image, null),
      );
    }
    await organize.updateTags([input.id], [REPORT_TAG], []);
  });
  return { itemId: input.id, collectionId, created };
}

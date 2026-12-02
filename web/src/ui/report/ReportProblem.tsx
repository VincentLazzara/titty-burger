// "Report a problem" (user, 2026-11-29: "Add quick bug note from saver, makes it easier than typing
// and pasting to claude"). ⌥⇧B (Alt+Shift+B, from anywhere, even a text field: the Saver
// extension's own commands are Alt+Shift+N and S, and neither the browser, the note editor nor the
// whiteboard uses this one) or the account menu's "Report a problem" opens a small sheet at once,
// the focus in its one text box. A picture pasted or dropped into it is attached. ⌘↵ (Ctrl↵) or
// Save keeps it as a note in "Saver feedback" tagged `bug` (data/report.ts), with what the user
// did not type: the page, the open item, the selection, the window, the theme, the build, the
// browser, the time and the recent console errors (lib/console_ring.ts). The context is read when
// the sheet opens, so it says where the user was, not the sheet. Typing is a draft in this browser
// (the two-tier rule): Escape closes the sheet and keeps it; Save clears it, and nothing written
// while it saves (the box is read-only then) brings it back. The toast comes only after the local
// commit; once the note is committed, nothing after it reports a failure or saves it twice.
// Round 2: the toast offers Open; the note gets its id when it is saved (the sheet's draft id was
// made when the library mounted it, so a report sorted by that time until the sync answered); and
// the words typed in the last 250 ms are kept when the tab is hidden or closed or the sheet goes.
import type { PreparedFile } from '@saver/extension/acquire/save';
import { uuid7 } from '@saver/extension/sync/hlc';
import { X } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { QuickNoteDraft, type Draft } from '@/data/drafts';
import { buildInfo, prepareReportImage, saveReport, type ReportContext } from '@/data/report';
import { cn } from '@/lib/cn';
import { recentConsole } from '@/lib/console_ring';
import { t } from '@/messages/t';
import { useApp, type AppState } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { pressable } from '@/ui/kit/pressable';
import { savedAction, useShowSaved } from '@/ui/capture/useCapture';
import { organizeMessage } from '@/ui/library/organize/errors';
import { MAX_NOTE_IMAGE_BYTES, NoteAssetError } from '@/ui/notebook/assets';
import type { Route } from '@/ui/route';
import { SearchContext, type SearchApi } from '@/ui/search/context';
import '@/styles/capture.css';

/** Window event: the account menu's "Report a problem". */
export const REPORT_OPEN_EVENT = 'saver:report-open';
/** The sheet's draft in this browser's drafts table (never synced). */
export const REPORT_DRAFT_KEY = 'report-problem';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const KEEP_MS = 250;

export function openReport(): void {
  window.dispatchEvent(new Event(REPORT_OPEN_EVENT));
}

/**
 * ⌥⇧B / Alt+Shift+B: by the key's place (on a Mac, ⌥⇧B types "ı") or by its letter (a layout
 * that puts B elsewhere); never while an input method is composing.
 */
export function isReportKey(e: KeyboardEvent): boolean {
  if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey || e.repeat || e.isComposing) return false;
  return e.code === 'KeyB' || e.key?.toLowerCase() === 'b';
}

/** The shortcut as the menu shows it. */
export const reportKeys = (): string => t(MAC ? 'report.keyMac' : 'report.keyOther');

interface Attached {
  key: string;
  file: Blob;
  url: string;
}

interface Where {
  route: Route;
  selectedIds: readonly string[];
  app: AppState;
  search: SearchApi | null;
}

/** Where the user is: read when the sheet opens. */
function snapshot({ route, selectedIds, app, search }: Where): ReportContext {
  const index = app.library.index;
  const collectionId = route.scope.kind === 'collection' ? route.scope.id : null;
  const item = route.item ? index.byId.get(route.item) : undefined;
  const typed = search?.active
    ? [...search.chips, search.typing.trim()].filter(Boolean).join(' ')
    : '';
  return {
    route: window.location.hash || '#/',
    page: document.title,
    collection: collectionId
      ? {
          id: collectionId,
          name: (index.collectionById.get(collectionId)?.name as string | undefined) ?? null,
        }
      : null,
    item: route.item
      ? {
          id: route.item,
          title: ((item?.title ?? item?.source_title) as string | undefined) ?? null,
          type: (item?.type as string | undefined) ?? null,
        }
      : null,
    selected: [...selectedIds],
    search: typed || null,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
    },
    theme: {
      shown: document.documentElement.dataset.theme ?? 'light',
      setting: app.prefs.theme,
      preset: app.prefs.preset,
    },
    online: app.online,
    build: buildInfo(),
    userAgent: navigator.userAgent,
    time: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
  };
}

const images = (files: Iterable<File> | ArrayLike<File> | undefined | null): File[] =>
  Array.from(files ?? []).filter((f) => /^image\//i.test(f.type));

export function ReportProblem({
  route,
  selectedIds,
}: {
  route: Route;
  selectedIds: readonly string[];
}) {
  const app = useApp();
  const { account, organize, local, notify } = app;
  const search = useContext(SearchContext);
  const toSaved = useShowSaved();
  const drafts = useMemo(
    () => new QuickNoteDraft(local, organize, REPORT_DRAFT_KEY),
    [local, organize],
  );
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => QuickNoteDraft.fresh());
  const [attached, setAttached] = useState<Attached[]>([]);
  const [saving, setSaving] = useState(false);
  const [context, setContext] = useState<{ ctx: ReportContext; logs: number } | null>(null);
  const typed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // While a save runs, nothing keeps the draft; each saved report starts a new generation, so a
  // keep scheduled before it can never write the saved draft back.
  const savingNow = useRef(false);
  const generation = useRef(0);
  // The draft waiting to be kept, and the generation it belongs to; and the one whose keep is still
  // being written, which the page going would drop as well.
  const pending = useRef<{ at: number; draft: Draft } | null>(null);
  const keeping = useRef<{ at: number; draft: Draft } | null>(null);
  // Where the focus was: it goes back there when the sheet closes (the dialog has no trigger).
  const opener = useRef<HTMLElement | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const where = useRef<Where>({ route, selectedIds, app, search });
  where.current = { route, selectedIds, app, search };

  /** Keeps the waiting draft now, unless a save has taken it since. */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const p = pending.current;
    pending.current = null;
    if (!p || p.at !== generation.current || savingNow.current) return;
    keeping.current = p;
    void drafts
      .keep(p.draft)
      .catch(() => undefined)
      .finally(() => {
        if (keeping.current === p) keeping.current = null;
      });
  }, [drafts]);

  // An unfinished report comes back (after a reload too).
  useEffect(() => {
    let alive = true;
    void drafts
      .load()
      .then((d) => {
        if (alive && d && !typed.current) setDraft(d);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      // The library goes (signing out): what waits is kept, not dropped.
      flush();
    };
  }, [drafts, flush]);

  // A hidden or closing tab keeps what was typed in its last 250 ms (AU-11's sweep). Firefox drops
  // an IndexedDB write started as the page goes, so the draft is rescued into localStorage first.
  useEffect(() => {
    const away = () => {
      const p = pending.current ?? keeping.current;
      if (p && p.at === generation.current && !savingNow.current) drafts.rescue(p.draft);
      flush();
    };
    const hidden = () => document.visibilityState === 'hidden' && away();
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', away);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [drafts, flush]);

  const focusField = () => {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  };

  const shown = useRef(false);
  shown.current = open;
  const show = useCallback(() => {
    // Pressed again while open: back to the text box, with the context read when it opened.
    if (!shown.current) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      setContext({ ctx: snapshot(where.current), logs: recentConsole().length });
      setOpen(true);
    }
    requestAnimationFrame(() => field.current?.focus());
  }, []);

  // Capture phase: the shortcut works wherever the focus is, a field or the notebook included.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isReportKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      show();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(REPORT_OPEN_EVENT, show);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(REPORT_OPEN_EVENT, show);
    };
  }, [show]);

  // The previews' object URLs go with the sheet.
  const attachedRef = useRef(attached);
  attachedRef.current = attached;
  useEffect(() => () => attachedRef.current.forEach((a) => URL.revokeObjectURL(a.url)), []);

  const change = (text: string) => {
    if (savingNow.current) return;
    typed.current = true;
    const next = { ...draft, text };
    setDraft(next);
    pending.current = { at: generation.current, draft: next };
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, KEEP_MS);
  };

  const attach = (files: File[]) => {
    const fits = files.filter((f) => f.size <= MAX_NOTE_IMAGE_BYTES);
    if (fits.length < files.length) notify(t('notebook.image.too_large'), 'error');
    if (!fits.length) return;
    setAttached((list) => [
      ...list,
      ...fits.map((file) => ({ key: uuid7(), file, url: URL.createObjectURL(file) })),
    ]);
  };

  const detach = (key: string) =>
    setAttached((list) => {
      const gone = list.find((a) => a.key === key);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((a) => a.key !== key);
    });

  const close = () => {
    clearTimeout(timer.current);
    pending.current = null;
    // A save under way clears the draft, or keeps it if it fails.
    if (!savingNow.current) void drafts.keep(draft).catch(() => undefined);
    setOpen(false);
  };

  const ready = Boolean(draft.text.trim()) || attached.length > 0;

  const save = async () => {
    if (savingNow.current || !ready) return;
    savingNow.current = true;
    clearTimeout(timer.current);
    pending.current = null;
    setSaving(true);
    const job = { draft, attached };
    let collectionId: string | null;
    let id = job.draft.id;
    try {
      // The note's id is made now: until the sync answers, it is the note's time (createdMs). A
      // draft whose note is stored (its save got that far before) keeps its id: nothing twice.
      if (!(await account.store.row('items', id))) id = uuid7();
      const prepared: PreparedFile[] = [];
      for (const a of job.attached) prepared.push(await prepareReportImage(a.file));
      ({ collectionId } = await saveReport(account, organize, {
        id,
        text: job.draft.text,
        images: prepared,
        context: context?.ctx ?? snapshot(where.current),
        logs: recentConsole(),
        collectionName: t('report.collection'),
      }));
    } catch (e) {
      // Not committed: the draft stays, and nothing is lost.
      savingNow.current = false;
      setSaving(false);
      await drafts.keep(job.draft).catch(() => undefined);
      notify(
        e instanceof NoteAssetError ? t(`notebook.image.${e.reason}`) : organizeMessage(e),
        'error',
      );
      return;
    }
    // Committed: a new report starts, whatever happens below.
    generation.current += 1;
    clearTimeout(timer.current);
    job.attached.forEach((a) => URL.revokeObjectURL(a.url));
    setAttached([]);
    setDraft(QuickNoteDraft.fresh());
    typed.current = false;
    setOpen(false);
    let name = t('report.collection');
    try {
      await drafts.keep({ ...job.draft, text: '' });
      const row = collectionId ? await account.store.row('collections', collectionId) : null;
      if (typeof row?.name === 'string') name = row.name;
    } catch {
      // The note is saved; a draft left behind would only reopen as text.
    }
    savingNow.current = false;
    setSaving(false);
    notify(t('report.saved', { name }), {
      key: 'report',
      action: savedAction(toSaved, collectionId, [id]),
    });
  };

  // Only what there is: "Adds this page, 2 selected items, the browser and the build".
  const hint = context
    ? t('report.attached', {
        list: [
          t('report.attachedPage'),
          context.ctx.selected.length
            ? t('report.attachedSelected', { count: context.ctx.selected.length })
            : null,
          context.logs ? t('report.attachedErrors', { count: context.logs }) : null,
          t('report.attachedEnd'),
        ]
          .filter(Boolean)
          .join(', '),
      })
    : null;
  const saveKeys = t(MAC ? 'report.saveKeyMac' : 'report.saveKeyOther');

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogContent
        title={t('report.title')}
        description={t('report.description')}
        data-report-sheet=""
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          focusField();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
        }}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          const files = images(e.dataTransfer.files);
          if (!files.length) return;
          e.preventDefault();
          attach(files);
        }}
        footer={
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-[12px] leading-snug text-muted">{hint}</p>
            <Button
              type="button"
              variant="tactile"
              className="capture-key h-[30px] shrink-0 gap-2 rounded-[9px] pr-2 pl-3"
              disabled={!ready || saving}
              onClick={() => void save()}
            >
              {saving ? t('report.saving') : t('report.save')}
              <kbd aria-hidden>{saveKeys}</kbd>
            </Button>
          </div>
        }
      >
        <textarea
          ref={field}
          value={draft.text}
          readOnly={saving}
          rows={5}
          data-report-field=""
          aria-label={t('report.label')}
          placeholder={t('report.placeholder')}
          onChange={(e) => change(e.target.value)}
          onPaste={(e) => {
            const files = images(e.clipboardData?.files);
            if (!files.length) return;
            attach(files);
            // A picture copied with its text (from a page) pastes both.
            if (!e.clipboardData.getData('text/plain')) e.preventDefault();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            }
          }}
          className="block min-h-[120px] w-full resize-y rounded-xl border border-line bg-bg px-3 py-2.5 text-[14px] leading-relaxed text-ink outline-none placeholder:text-muted focus:border-ink/25"
        />
        {attached.length > 0 && (
          <ul aria-label={t('report.images')} className="mt-3 flex flex-wrap gap-2">
            {attached.map((a, i) => (
              <li key={a.key} data-report-image="" className="relative">
                <img
                  src={a.url}
                  alt=""
                  className="size-16 rounded-lg border border-line object-cover"
                />
                <button
                  type="button"
                  aria-label={t('report.removeImage', { n: i + 1 })}
                  onClick={() => detach(a.key)}
                  className={cn(
                    pressable,
                    'absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-ink text-surface shadow-(--panel-shadow)',
                  )}
                >
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

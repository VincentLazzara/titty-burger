// The capture bar (R-10, R-51, 07 §4.10; contract C15), in the sidebar (the user, 2026-11-13:
// "instead of having that new note on EVERY single page, just add a text box inside the side
// menu"; SideCapture.tsx): one field for notes, links and files, saving to the collection shown. At rest a 44 px pill; focus opens it in place into a
// 132 px note card (the content below slides down over --dur). Typed text is a draft in this
// browser at once (the two-tier rule; Home and each collection keep their own) and ⌘↵ saves it
// as a note where it was written. A lone http(s) URL saves on Enter as a bookmark, and text that is
// only links (several URLs, or a title line then its URL) as one bookmark each (AU-6). Esc closes it
// and keeps the draft. Files pasted into it or picked with the clip save at once. It keeps
// `data-quick-note`, the quick-note cell's hook for tests and shortcuts.
//
// Round 2: the toast says where a note or link went and offers Open (AU-8); the note takes the
// time it was saved (data/drafts.ts); the field holds still while it saves, so nothing typed then
// writes the saved draft back; the draft waiting to be kept is kept when the bar goes (another
// collection's bar takes its place) or the tab is hidden, and rescued into localStorage when the
// page goes (AU-11); and a press elsewhere closes the bar only once it is over, so the sidebar
// entries below don't slide out from under the pointer between its down and its up.
import { CornerDownLeft, Link2, Paperclip, Plus } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { captureLinks, fileInputs, linkInputs, type CaptureLink } from '@/data/capture';
import { draftKey, QuickNoteDraft, type Draft } from '@/data/drafts';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { organizeMessage } from '@/ui/library/organize/errors';
import { savedAction, useCapture, useShowSaved } from './useCapture';
import '@/styles/capture.css';

/** Window event: N with no capture field shown opens one (the rail's or the phone's + button). */
export const CAPTURE_OPEN_EVENT = 'saver:capture-open';

/** Window event: text pasted outside a field opens the bar with it (useCaptureDrop). */
export const CAPTURE_TEXT_EVENT = 'saver:capture-text';
export interface CaptureTextDetail {
  collectionId: string | null;
  text: string;
}

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const KEEP_MS = 250;

function domainOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export interface CaptureBarProps {
  collectionId: string | null;
  /** 'side': the sidebar's narrow field (and the + button's popover); 'bar': the wide pill. */
  variant?: 'bar' | 'side';
  placeholder?: string;
  autoFocus?: boolean;
  /** A note or link was saved. */
  onSaved?(): void;
}

export function CaptureBar({
  collectionId,
  variant = 'bar',
  placeholder,
  autoFocus = false,
  onSaved,
}: CaptureBarProps) {
  const { local, organize, notify } = useApp();
  const { run, where } = useCapture(collectionId);
  const show = useShowSaved();
  const place = where ?? t('nav.home');
  const drafts = useMemo(
    () => new QuickNoteDraft(local, organize, draftKey(collectionId)),
    [local, organize, collectionId],
  );
  const [draft, setDraft] = useState<Draft>(() => QuickNoteDraft.fresh());
  const [restored, setRestored] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const typed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The draft waiting to be kept, with the place it belongs to (AU-11); and the one whose keep is
  // still being written, which the page going would drop as well.
  const pending = useRef<{ drafts: QuickNoteDraft; draft: Draft } | null>(null);
  const keeping = useRef<{ drafts: QuickNoteDraft; draft: Draft } | null>(null);
  const savingNow = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const hintId = useId();

  /** Keeps the waiting draft now. */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    keeping.current = p;
    void p.drafts
      .keep(p.draft)
      .catch(() => undefined)
      .finally(() => {
        if (keeping.current === p) keeping.current = null;
      });
  }, []);
  /** Nothing waits any more: a save keeps or clears the draft itself. */
  const drop = () => {
    clearTimeout(timer.current);
    pending.current = null;
    keeping.current = null;
  };

  // A hidden or closing tab keeps what was typed in its last 250 ms (AU-11). Firefox drops an
  // IndexedDB write started as the page goes, so the draft is rescued into localStorage first.
  useEffect(() => {
    const away = () => {
      const p = pending.current ?? keeping.current;
      if (p) p.drafts.rescue(p.draft);
      flush();
    };
    const hidden = () => document.visibilityState === 'hidden' && away();
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', away);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [flush]);

  // A press anywhere: the focus leaves on its pointerdown, and closing then would slide what is
  // below (the sidebar's entries) out from under the pointer before its pointerup, so the click
  // landed on nothing (round 2). While a press is on, the bar closes when it ends.
  const pressing = useRef(false);
  const closeAfter = useRef(false);
  useEffect(() => {
    const down = () => (pressing.current = true);
    const up = () => {
      pressing.current = false;
      if (!closeAfter.current) return;
      closeAfter.current = false;
      // After the click this press makes, and only if the focus did not come back.
      setTimeout(() => {
        if (!root.current?.contains(document.activeElement)) setOpen(false);
      }, 0);
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);

  // Each place has its own draft: switching collections shows that one's.
  useEffect(() => {
    let alive = true;
    typed.current = false;
    setDraft(QuickNoteDraft.fresh());
    setRestored(false);
    void drafts
      .load()
      .then((d) => {
        // Text typed before the restore finished wins.
        if (alive && d && !typed.current) {
          setDraft(d);
          setRestored(true);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      // Going (another collection's bar takes this one's place): what waits is kept, not dropped.
      flush();
    };
  }, [drafts, flush]);

  const keepSoon = useCallback(
    (next: Draft) => {
      pending.current = { drafts, draft: next };
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, KEEP_MS);
    },
    [drafts, flush],
  );

  const change = (text: string) => {
    // A save is under way: it keeps or clears this draft itself (the field is read-only then).
    if (savingNow.current) return;
    typed.current = true;
    setRestored(false);
    const next = { ...draft, text };
    setDraft(next);
    keepSoon(next);
  };

  const reset = () => {
    drop();
    setDraft(QuickNoteDraft.fresh());
    setRestored(false);
    typed.current = false;
  };

  // Text that is only links (one or several URLs, each maybe after a title line) saves as one
  // bookmark per URL, on Enter or ⌘↵ (AU-6); any other text is a note.
  const links = captureLinks(draft.text);
  const url = links?.[0]?.url ?? null;
  const hasText = Boolean(draft.text.trim());

  const saveLinks = async (list: CaptureLink[]) => {
    if (savingNow.current) return;
    drop();
    savingNow.current = true;
    setSaving(true);
    try {
      const result = await run(linkInputs(list), { quiet: true });
      if (result.saved.length) {
        await drafts.keep({ ...draft, text: '' }).catch(() => undefined);
        const count = result.saved.length;
        const ids = result.saved;
        // Where they went, and the way there (AU-8): one link opens; several show their place, at
        // their cards.
        notify(
          count === 1
            ? t('capture.savedLink', { name: place })
            : t('capture.savedLinks', { count, name: place }),
          { key: 'capture', action: savedAction(show, collectionId, ids) },
        );
        reset();
        onSaved?.();
      }
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };

  const save = async () => {
    if (savingNow.current || !hasText) return;
    if (links) return saveLinks(links);
    drop();
    savingNow.current = true;
    setSaving(true);
    try {
      const id = await drafts.save(draft, collectionId);
      if (id) {
        // Where it went, and Open (AU-8: "Note saved" said neither; the user saved notes twice).
        notify(t('capture.savedNote', { name: place }), {
          key: 'capture',
          action: savedAction(show, collectionId, [id]),
        });
        reset();
        onSaved?.();
      }
    } catch (e) {
      // The draft stays: nothing is lost when Save fails.
      await drafts.keep(draft).catch(() => undefined);
      notify(organizeMessage(e), 'error');
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };

  // Text pasted elsewhere in the window (useCaptureDrop) opens this bar with it.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    const on = (event: Event) => {
      const detail = (event as CustomEvent<CaptureTextDetail>).detail;
      if (!detail || detail.collectionId !== collectionId) return;
      event.preventDefault();
      const d = draftRef.current;
      const text = d.text.trim() ? `${d.text.replace(/\s+$/, '')}\n${detail.text}` : detail.text;
      const next = { ...d, text };
      typed.current = true;
      setRestored(false);
      setDraft(next);
      setOpen(true);
      keepSoon(next);
      requestAnimationFrame(() => {
        const el = field.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    };
    window.addEventListener(CAPTURE_TEXT_EVENT, on);
    return () => window.removeEventListener(CAPTURE_TEXT_EVENT, on);
  }, [collectionId, keepSoon]);

  const status = saving
    ? t('capture.saving')
    : links && links.length > 1
      ? t('capture.linksReady', { count: links.length })
      : url
        ? t('capture.linkReady', { domain: domainOf(url) })
        : restored
          ? t('capture.restored')
          : hasText
            ? t('capture.draft')
            : null;

  const keys = MAC ? t('capture.keys.mac') : t('capture.keys.other');

  return (
    <div
      ref={root}
      className="capture-bar"
      data-capture-bar
      data-variant={variant}
      data-open={open ? 'true' : 'false'}
      data-link={url ? 'true' : 'false'}
      onFocus={() => (closeAfter.current = false)}
      onBlur={(e) => {
        if (root.current?.contains(e.relatedTarget as Node | null)) return;
        if (pressing.current) closeAfter.current = true;
        else setOpen(false);
      }}
    >
      <div className="capture-row">
        <span className="capture-plus" aria-hidden>
          {url ? <Link2 /> : <Plus />}
        </span>
        <textarea
          ref={field}
          value={draft.text}
          readOnly={saving}
          rows={1}
          autoFocus={autoFocus}
          onFocus={() => setOpen(true)}
          onChange={(e) => change(e.target.value)}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files && files.length) {
              e.preventDefault();
              void run(fileInputs(files));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              e.currentTarget.blur();
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && links) {
              e.preventDefault();
              void saveLinks(links);
            }
          }}
          placeholder={placeholder ?? t('capture.placeholder')}
          aria-label={t('capture.label')}
          aria-describedby={hintId}
          data-quick-note
          className="capture-field"
        />
        <span className="capture-rest-hint" aria-hidden>
          <kbd>{keys}</kbd>
          {t('capture.save')}
        </span>
      </div>
      <div className="capture-foot">
        <span id={hintId} className={cn('capture-status', url && 'is-link')} aria-live="polite">
          {status ?? (
            <span className="capture-esc-hint">
              <kbd>{t('capture.escKey')}</kbd> {t('capture.closeHint')}
            </span>
          )}
        </span>
        <button
          type="button"
          className="capture-icon-button"
          aria-label={t('capture.attach')}
          onClick={() => picker.current?.click()}
          tabIndex={open ? 0 : -1}
        >
          <Paperclip />
        </button>
        <Button
          type="button"
          variant="tactile"
          className="capture-key h-[30px] gap-2 rounded-[9px] pr-2 pl-3"
          disabled={!hasText || saving}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void save()}
          tabIndex={open ? 0 : -1}
        >
          {links && links.length > 1
            ? t('capture.saveLinks', { count: links.length })
            : url
              ? t('capture.saveLink')
              : t('capture.save')}
          <kbd aria-hidden>{url ? <CornerDownLeft /> : keys}</kbd>
        </Button>
      </div>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length) void run(fileInputs(files));
          e.target.value = '';
        }}
      />
    </div>
  );
}

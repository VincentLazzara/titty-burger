// The head of a collection page (WP-10.15, ADR-0013 §3; Craft's page head): the cover image as a
// band that fades into the document (drag its foot to make it taller or shorter), the parent
// collection, the collection's name (edit it in place to rename the collection) after its
// identity mark (its icon, as on its sidebar row: audit #3; 2026-11-21) and in its title style
// with the "Aa" button that edits it (TitleDisplay.tsx), how many
// items and rows the tab on show has (audit #35), the page's actions: undo and redo, the layout of
// "Everything else" (the library's view switch), Insert and Customize; and under them the capture
// bar, which saves into this collection (C15).
//
// WP-10.65 (ADR-0021 §4): the band's "Header style" opens the header's image, effect and height;
// while its Effect tab shows a choice, the band draws that choice over the header.
import {
  Columns3,
  Film,
  ImageOff,
  LayoutGrid,
  Link2,
  List,
  Paintbrush,
  Plus,
  Redo2,
  Sparkle,
  Undo2,
} from 'lucide-react';
import type { Row } from '@saver/extension/sync/merge';
import { motion, useReducedMotion } from 'motion/react';
import { useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import type { PageEditor } from '@/core/page/editor';
import type { RowLayout } from '@/core/page/layouts';
import type { Block, Page } from '@/core/page/model';
import { isNotebook } from '@/core/page/notebook';
import { COVER_HEIGHT } from '@/core/page/style';
import { ruleOf } from '@/core/smart_rule';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { renameCollection } from '@/ui/library/organize/rename';
import { Button } from '@/ui/kit/button';
import { easeLayout } from '@/ui/kit/motion';
import { Tip } from '@/ui/kit/popover';
import { pressable } from '@/ui/kit/pressable';
import { Segmented } from '@/ui/kit/segmented';
import { AssetImage, fullAsset, useMediaRow } from '@/ui/library/media';
import { SmartRuleDialog } from '@/ui/library/organize/SmartRuleDialog';
import { ruleSummary } from '@/ui/library/organize/smart_summary';
import { Breadcrumbs } from './Breadcrumbs';
import { usePage } from './context';
import { coverFileOf, useCoverUpload } from './style/coverUpload';
import { HeaderStyleButton } from './style/HeaderStyle';
import { usePagePreview } from './style/pageFx';
import { PageTitle } from './TitleDisplay';

/** The layouts the header offers for "Everything else" (any row layout is valid). */
export const REST_LAYOUTS: readonly RowLayout[] = ['masonry', 'grid', 'list', 'links', 'film'];
const REST_ICONS: Partial<Record<RowLayout, typeof List>> = {
  masonry: Columns3,
  grid: LayoutGrid,
  list: List,
  links: Link2,
  film: Film,
};

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether the editor can undo and redo now, live. */
export function useHistory(editor: PageEditor): { canUndo: boolean; canRedo: boolean } {
  const bits = useSyncExternalStore(
    (cb) => editor.history.subscribe(cb),
    () => (editor.history.canUndo ? 1 : 0) | (editor.history.canRedo ? 2 : 0),
  );
  return { canUndo: (bits & 1) !== 0, canRedo: (bits & 2) !== 0 };
}

/**
 * What the header counts: the items and rows of the tab on show (its rows, and "Everything else"
 * where the cards show: on their own tab, 2026-11-29); the whole page when it has no tabs.
 */
export function tabStats(
  page: Pick<Page, 'tabs' | 'rows' | 'rest' | 'rowOf'> & Partial<Pick<Page, 'byId'>>,
  blocks: readonly (Pick<Block, 'id' | 'kind'> & Partial<Pick<Block, 'props'>>)[],
  // Where the cards show (core/page/tabs.ts): "Everything else" counts on that tab only.
  { rest = true, tabbed = page.tabs.length > 0 }: { rest?: boolean; tabbed?: boolean } = {},
): { items: number; rows: number } {
  // A notebook holds pages, not a row of cards (core/page/notebook.ts): its pages count as items.
  const rows = blocks.filter(
    (b) => b.kind === 'row' && !isNotebook({ kind: b.kind, props: b.props ?? {} }),
  );
  if (!tabbed) {
    const cardRows = [...page.rows.keys()].filter((id) => {
      const b = page.byId?.get(id);
      return !b || !isNotebook(b);
    });
    return { items: page.rowOf.size, rows: cardRows.length };
  }
  const ids = new Set<string>();
  for (const r of rows) for (const m of page.rows.get(r.id) ?? []) ids.add(m.id as string);
  if (rest) for (const m of page.rest) ids.add(m.id as string);
  return { items: ids.size, rows: rows.length };
}

/**
 * A smart space's page says so beside its count (WP-10.55; the design review, SR 31, 36): a
 * "Smart" pill with the rule in the editor's words ("Image or Snip · Saved in the last 7 days")
 * and Edit rule, in the page's ink so it reads on any page colour.
 */
export function SmartMeta({ collection }: { collection: Row }) {
  const { library } = useApp();
  const [open, setOpen] = useState(false);
  const rule = ruleOf(collection);
  if (!rule) return null;
  const summary = ruleSummary(rule, (id) => {
    const c = library.index.collectionById.get(id);
    return c ? String(c.name ?? '') : null;
  });
  return (
    <>
      <span className="smart-pill" data-smart-pill="">
        <Sparkle className="smart-pill-glyph" aria-hidden />
        <span className="smart-pill-label">{t('smart.pill')}</span>
        <Tip label={summary}>
          <span className="smart-pill-rule" data-smart-summary="" tabIndex={-1}>
            {summary}
          </span>
        </Tip>
        <button
          type="button"
          className="smart-pill-edit pressable"
          data-smart-page=""
          aria-label={t('smart.pillEdit', { summary })}
          onClick={() => setOpen(true)}
        >
          {t('smart.edit')}
        </button>
      </span>
      <SmartRuleDialog open={open} onOpenChange={setOpen} collection={collection} />
    </>
  );
}

export function PageHeader() {
  const { library, organize, notify } = useApp();
  const ctx = usePage();
  const { collection, style, editor, run, inspector, page } = ctx;
  const name = (collection?.name as string | undefined) ?? '';
  const history = useHistory(editor);
  const coverItem = style.cover ? library.index.byId.get(style.cover) : undefined;
  const cover =
    coverItem && coverItem.deleted_at == null && coverItem.purged_at == null
      ? fullAsset(coverItem, library.assets.get(coverItem.id))
      : null;
  // An uploaded cover (WP-10.35, ADR-0018 §7) takes the item cover's place.
  const media = useMediaRow(style.coverMedia);
  // The tab on show: its blocks under the ones on every tab, and the cards when they are here.
  const { items: count, rows } = tabStats(page, [...ctx.tabs.frozen, ...ctx.blocks], {
    rest: ctx.cardsHere,
    tabbed: ctx.tabs.tabbed,
  });
  const undoKey = isMac ? '⌘Z' : 'Ctrl+Z';
  const redoKey = isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z';

  return (
    <header className="page-header">
      {style.coverMedia ? (
        <CoverBand asset={null} media={media} height={style.coverHeight} />
      ) : (
        cover && <CoverBand asset={cover} height={style.coverHeight} />
      )}
      <div className="page-titlebar">
        <div className="min-w-0 flex-[1_1_280px]">
          <Breadcrumbs collectionId={ctx.collectionId} />
          <PageTitle
            name={name}
            onRename={(v) => void renameCollection(organize, notify, ctx.collectionId, name, v)}
          />
          <div className="page-meta">
            <span className="tabular-nums">{t('page.count', { count })}</span>
            {rows > 0 && (
              <>
                <span aria-hidden>·</span>
                <span className="tabular-nums">{t('page.rows', { count: rows })}</span>
              </>
            )}
            {collection && library.index.isSmart(ctx.collectionId) && (
              <SmartMeta collection={collection} />
            )}
          </div>
        </div>
        <div className="page-actions">
          <div className="flex items-center">
            <Tip label={t('page.undo', { keys: undoKey })}>
              <Button
                size="icon"
                variant="ghost"
                className="rounded-full"
                aria-label={t('page.undoLabel')}
                disabled={!history.canUndo}
                onClick={() => void run((ed) => ed.undo())}
              >
                <Undo2 />
              </Button>
            </Tip>
            <Tip label={t('page.redo', { keys: redoKey })}>
              <Button
                size="icon"
                variant="ghost"
                className="rounded-full"
                aria-label={t('page.redoLabel')}
                disabled={!history.canRedo}
                onClick={() => void run((ed) => ed.redo())}
              >
                <Redo2 />
              </Button>
            </Tip>
          </div>
          <Segmented<RowLayout>
            value={style.restLayout}
            onChange={(v) => void run((ed) => ed.setStyle({ rest_layout: v }))}
            label={t('page.rest.layout')}
            options={REST_LAYOUTS.map((l) => {
              const Icon = REST_ICONS[l]!;
              return {
                value: l,
                label: t(`page.layout.${l}`),
                icon: <Icon className="size-[15px]" aria-hidden />,
              };
            })}
          />
          <Button
            variant="secondary"
            className="rounded-full"
            aria-pressed={inspector.open && inspector.tab === 'insert'}
            data-inspector-opener=""
            onClick={() =>
              inspector.open && inspector.tab === 'insert'
                ? inspector.setOpen(false)
                : inspector.show('insert')
            }
          >
            <Plus />
            <span className="hidden sm:inline">{t('page.insert.button')}</span>
          </Button>
          <Button
            variant="secondary"
            className="rounded-full"
            aria-pressed={inspector.open && inspector.tab === 'style'}
            data-inspector-opener=""
            onClick={() =>
              inspector.open && inspector.tab === 'style'
                ? inspector.setOpen(false)
                : inspector.show('style')
            }
          >
            <Paintbrush className="text-mark" />
            <span className="hidden sm:inline">{t('page.customize')}</span>
          </Button>
        </div>
      </div>
    </header>
  );
}

function CoverBand({
  asset,
  media = null,
  height,
}: {
  asset: ReturnType<typeof fullAsset> | null;
  /** An uploaded cover's collection_media row; its band shows empty until the row is here. */
  media?: Row | null;
  height: number;
}) {
  const { run, whenPage } = usePage();
  const reduce = useReducedMotion();
  const [live, setLive] = useState<number | null>(null);
  const start = useRef<{ y: number; h: number } | null>(null);
  const shown = live ?? height;
  // The height dragged to stays until the page shows it (not just until the write is done, which
  // would jump back to the old height for a moment); a failed write shows the old one at once.
  const save = (h: number) => {
    setLive(h);
    void run(async (ed) => {
      await ed.setStyle({ cover_height: h });
      return true;
    })
      .then((ok) => ok && whenPage((p) => p.style.coverHeight === h, 1500))
      .finally(() => setLive((now) => (now === h ? null : now)));
  };
  const cancel = () => {
    start.current = null;
    setLive(null);
  };
  // A picture dropped or pasted on the band becomes the cover (WP-10.35); not an item.
  const upload = useCoverUpload();
  const preview = usePagePreview('header');
  const [dropping, setDropping] = useState(false);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <motion.div
      className="page-cover group/cover"
      data-dropping={dropping || undefined}
      title={dropping ? t('page.cover.dropHint') : undefined}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setDropping(false);
        const file = coverFileOf(e.dataTransfer);
        if (file) void upload(file);
      }}
      onPaste={(e) => {
        const file = coverFileOf(e.clipboardData);
        if (!file) return;
        e.preventDefault();
        void upload(file);
      }}
      style={{ height: shown }}
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={easeLayout}
    >
      <AssetImage
        asset={asset}
        media={media}
        full
        alt=""
        className="size-full"
        data-collection-cover=""
      />
      {preview && (
        <img src={preview.url} alt="" className="page-cover-preview" data-cover-preview="" />
      )}
      <span className="page-cover-fade" aria-hidden />
      <HeaderStyleButton />
      <button
        type="button"
        className={cn('page-cover-remove', pressable)}
        onClick={() => void run((ed) => ed.setStyle({ cover: null }))}
      >
        <ImageOff className="size-3.5" aria-hidden />
        {t('page.cover.remove')}
      </button>
      <Tip label={t('page.cover.resize')}>
        <button
          type="button"
          className="page-cover-handle"
          aria-label={t('page.cover.resize')}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { y: e.clientY, h: shown };
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const next = start.current.h + (e.clientY - start.current.y);
            setLive(Math.round(Math.min(COVER_HEIGHT.max, Math.max(COVER_HEIGHT.min, next))));
          }}
          onPointerUp={() => {
            if (!start.current) return;
            start.current = null;
            if (live !== null && live !== height) save(live);
            else setLive(null);
          }}
          // A drag the browser takes back (a touch turned scroll, a lost capture) changes nothing.
          onPointerCancel={cancel}
          onLostPointerCapture={() => start.current && cancel()}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            const next = Math.min(
              COVER_HEIGHT.max,
              Math.max(COVER_HEIGHT.min, height + (e.key === 'ArrowDown' ? 24 : -24)),
            );
            void run((ed) => ed.setStyle({ cover_height: next }));
          }}
        />
      </Tip>
    </motion.div>
  );
}

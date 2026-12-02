// Lines written on collection pages that match the search (audit AU-7): above the item results,
// each hit names its page and shows the line; choosing one ends the search and opens the page at
// that line (ui/page/reveal.ts). The page rows are read only while the search has text; the read
// is live (a sync that writes page rows reads them again), and the page-text index is built once
// per read (core/page/page_search.ts). Lines are text nodes, never HTML; the search's highlight
// marks them with the CSS Custom Highlight API (highlight.ts).
import type { Row } from '@saver/extension/sync/merge';
import { CheckSquare, FileText, Square } from 'lucide-react';
import { useMemo } from 'react';
import { PageTextIndex, type PageHit } from '@/core/page/page_search';
import { useLive } from '@/data/live';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { requestReveal } from '@/ui/page/reveal';
import { useSearch } from './context';

const NO_ROWS: Row[] = [];

/** The page lines that match `text`; none while `text` is empty. */
export function usePageHits(text: string, collectionId: string | null): PageHit[] {
  const { account, library } = useApp();
  const on = text.trim().length > 0;
  const rows = useLive(
    async () =>
      on
        ? (await account.store.db.rows.where('entity').equals('page_blocks').toArray()).map(
            (r) => r.data as Row,
          )
        : NO_ROWS,
    [account, on],
    NO_ROWS,
  );
  const collections = library.index.collectionById;
  const index = useMemo(
    () => new PageTextIndex(rows, (id) => collections.has(id)),
    [rows, collections],
  );
  // In the sidebar's order of the pages (the index's collections, as listed there).
  const rank = useMemo(() => {
    const at = new Map(library.index.collections.map((c, i) => [c.id, i]));
    return (id: string) => at.get(id) ?? at.size;
  }, [library.index]);
  return useMemo(
    () => index.search(text, { collectionId, rank }),
    [index, text, collectionId, rank],
  );
}

export function PageHits({ hits }: { hits: PageHit[] }) {
  const { library } = useApp();
  const search = useSearch();
  if (!hits.length) return null;
  return (
    <section className="page-hits" aria-labelledby="page-hits-head" data-page-hits>
      <h2 id="page-hits-head" className="page-hits-head">
        {t('search.pageHits', { count: hits.length })}
      </h2>
      <ul className="page-hits-list">
        {hits.map((hit) => {
          const name = String(library.index.collectionById.get(hit.collectionId)?.name ?? '');
          const href = `#/c/${encodeURIComponent(hit.collectionId)}`;
          const Icon = hit.style === 'todo' ? (hit.checked ? CheckSquare : Square) : FileText;
          return (
            <li key={hit.blockId}>
              <a
                href={href}
                className="page-hit pressable"
                data-page-hit={hit.blockId}
                aria-label={t('search.pageHitLabel', { line: hit.line, page: name })}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  requestReveal(hit);
                  search.clear();
                  location.hash = href;
                }}
              >
                <Icon className="page-hit-icon" aria-hidden />
                <span className="page-hit-line">{hit.line}</span>
                <span className="page-hit-page">{name}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// A page's path above its title (ADR-0018 §6): each ancestor a link, "/" between them. Past three
// links the middle levels fold into "…", a menu of them; a collapsed path keeps the root and the
// two nearest levels.
import type { Row } from '@saver/extension/sync/merge';
import { Fragment } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/ui/kit/menu';

export const MAX_CRUMBS = 3;

export type Crumb = { kind: 'link'; row: Row } | { kind: 'more'; rows: Row[] };

/** The crumbs for these ancestors, root first. */
export function crumbs(ancestors: Row[], max = MAX_CRUMBS): Crumb[] {
  if (ancestors.length <= max) return ancestors.map((row) => ({ kind: 'link', row }));
  const tail = ancestors.slice(ancestors.length - (max - 1));
  return [
    { kind: 'link', row: ancestors[0] },
    { kind: 'more', rows: ancestors.slice(1, ancestors.length - tail.length) },
    ...tail.map((row): Crumb => ({ kind: 'link', row })),
  ];
}

const href = (row: Row) => `#/c/${encodeURIComponent(row.id)}`;

export function Breadcrumbs({ collectionId }: { collectionId: string }) {
  const { library } = useApp();
  const path = library.index.hierarchy.path(collectionId).slice(0, -1);
  if (!path.length) return null;
  return (
    <nav aria-label={t('page.breadcrumbs')} className="page-crumbs" data-breadcrumbs>
      {crumbs(path).map((c, i) => (
        <Fragment key={c.kind === 'link' ? c.row.id : 'more'}>
          {i > 0 && (
            <span className="page-crumb-sep" aria-hidden>
              /
            </span>
          )}
          {c.kind === 'link' ? (
            <a href={href(c.row)} className="page-parent">
              {c.row.name as string}
            </a>
          ) : (
            <Menu>
              <MenuTrigger asChild>
                <button
                  type="button"
                  className="page-parent page-crumb-more"
                  aria-label={t('page.breadcrumbsMore', { count: c.rows.length })}
                >
                  …
                </button>
              </MenuTrigger>
              <MenuContent align="start">
                {c.rows.map((row) => (
                  <MenuItem key={row.id} onSelect={() => (location.hash = href(row))}>
                    {row.name as string}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

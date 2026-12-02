// A parent page's nested parts (ADR-0018 §3–§5): the read-down sections after its own blocks (one
// per direct child: a heading that opens the child, then the child's subtree items in its page's
// order), the derived "Subcollections" strip above its own items, and the context the item cards
// read for their home tag and the link actions.
import { ArrowUpRight } from 'lucide-react';
import { useMemo } from 'react';
import type { Row } from '@saver/extension/sync/merge';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { CollectionCard } from '@/ui/home/CollectionStrip';
import { FolderStack } from '@/ui/home/FolderStack';
import { collectionMembers } from '@/ui/library/counts';
import { useScheme } from '@/ui/look/scheme';
import { SubDropContext } from '@/ui/library/drag/subDrop';
import { usePage } from './context';
import { tokenColor } from './style/tokens';
import { useNest } from './nest_context';
import { restLook } from './items/geometry';
import { ItemField } from './items/ItemField';

/** The sections under the page's own items; nothing when read-down is off or there are none. */
export function ReadDownSections() {
  const { sections } = useNest();
  const { style } = usePage();
  const { library } = useApp();
  if (!sections.length) return null;
  const look = restLook(style.restLayout, style.restSize);
  return (
    <div className="page-down" data-read-down>
      {sections.map((s) => {
        const child = library.index.collectionById.get(s.childId);
        if (!child) return null;
        const name = child.name as string;
        return (
          <section
            key={s.childId}
            className="page-down-section"
            aria-label={name}
            data-read-down-section={s.childId}
          >
            <header className="page-down-head">
              <a href={`#/c/${encodeURIComponent(s.childId)}`} className="page-down-title">
                <span className="truncate">{name}</span>
                <ArrowUpRight className="page-down-arrow size-3.5" aria-hidden />
              </a>
              <span className="page-count tabular-nums">{s.container.items.length}</span>
            </header>
            <ItemField
              container={s.container}
              look={look}
              label={name}
              quiet
              empty={
                <span className="page-empty-hint">
                  <span className="page-empty-line">{t('page.down.empty', { name })}</span>
                </span>
              }
            />
          </section>
        );
      })}
    </div>
  );
}

/**
 * The bento's template (2026-11-29, the user: "subcollections should not scroll. should be bento
 * layout, resize to fit"): tree.css lays one to six cards by a template per count, and seven or
 * more in four columns under a 2×2 hero, the last row closed by `rem` (what is left after the
 * first five, in fours); `odd` makes the first card span both columns of the narrow bento.
 */
export function bentoCount(n: number): Record<`data-${string}`, string | undefined> {
  return {
    'data-count': n <= 6 ? String(n) : 'many',
    'data-rem': n > 6 ? String((n - 5) % 4) : undefined,
    'data-odd': n % 2 ? '' : undefined,
  };
}

/**
 * The children's cards, when the page has children and no collection card of its own, as a
 * bento that fits the page's width with no sideways scroll; or, with the Folders look
 * (WP-10.62), the children as a stack of folders in the page's color scheme.
 */
export function ChildrenStrip() {
  const { collectionId, page, style } = usePage();
  const { library, calendar, prefs } = useApp();
  const scheme = useScheme();
  const children = library.index.hierarchy.children(collectionId);
  const members = useMemo(
    () => collectionMembers(library.index, calendar),
    [library.index, calendar],
  );
  const entries = useMemo(
    () => children.map((c: Row) => ({ collection: c, items: members.get(c.id) ?? [] })),
    [children, members],
  );
  const hasCards = [...page.byId.values()].some((b) => b.kind === 'collection');
  if (!style.childrenStrip || !children.length || hasCards) return null;
  const folders = style.childrenLook === 'folders';
  return (
    <SubDropContext.Provider value>
      <section
        className={folders ? 'page-children is-folders' : 'page-children'}
        aria-label={t('page.children.title')}
        data-children-strip
        data-children-look={style.childrenLook}
      >
        <h2 className="page-children-title">{t('page.children.title')}</h2>
        {folders ? (
          <FolderStack
            entries={entries}
            palette={style.childrenPalette}
            hover={style.childrenHover}
            dark={style.dark ?? scheme === 'dark'}
            accent={style.accent ?? prefs.accent ?? tokenColor('--accent', '#ec5b2a')}
            label={t('page.children.title')}
          />
        ) : (
          <div className="page-children-bento" {...bentoCount(children.length)}>
            {children.map((c: Row) => (
              <CollectionCard
                key={c.id}
                collection={c}
                items={members.get(c.id) ?? []}
                parent={null}
              />
            ))}
          </div>
        )}
      </section>
    </SubDropContext.Provider>
  );
}

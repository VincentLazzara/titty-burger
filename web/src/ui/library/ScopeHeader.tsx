// The title of a library view and its count (type, tag, Trash, a saved search). Home, search
// results and collections have their own heads; the layout controls moved to the Display bar
// (R-13, F12). Trash says how long it keeps things and offers "Empty trash…" (audit #58).
import { Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { TRASH_DAYS } from '@/core/scope';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Segmented } from '@/ui/kit/segmented';
import { act } from '@/ui/library/organize/errors';
import { useRoute, type Route } from '@/ui/route';
import { useUi } from './ui-state';

export function ScopeHeader({
  route,
  count,
  savedName,
}: {
  route: Route;
  count: number;
  savedName: string | null;
}) {
  const { library } = useApp();
  const scope = route.scope;
  let title: string;
  if (savedName) title = savedName;
  else if (scope.kind === 'category') title = t(`category.${scope.category}`);
  else if (scope.kind === 'tag')
    title = `#${library.index.tagNames().find((n) => n.norm === scope.norm)?.display ?? scope.norm}`;
  else title = t(`scope.${scope.kind}`);
  const trash = scope.kind === 'trash';
  return (
    <header className="scope-head" data-scope-head>
      <div className="min-w-0 flex-1">
        <h1 className="flex items-baseline gap-3 truncate">
          <span className="font-display truncate text-[32px] leading-[1.1] tracking-[-0.015em] italic md:text-[38px]">
            {title}
          </span>
          <span className="text-[13px] font-medium text-muted tabular-nums">{count}</span>
        </h1>
        {trash && (
          <p className="mt-1.5 text-[13px] text-muted" data-trash-note>
            {t('trash.note', { days: TRASH_DAYS })}
          </p>
        )}
        {/* The page says what it is once: here while it lists something, else its empty state. */}
        {scope.kind === 'later' && count > 0 && (
          <p className="mt-1.5 text-[13px] text-muted" data-later-note>
            {t(scope.read ? 'scope.laterReadNote' : 'scope.laterNote')}
          </p>
        )}
      </div>
      {scope.kind === 'later' && <LaterSwitch route={route} />}
      {trash && count > 0 && <EmptyTrash />}
    </header>
  );
}

/** "Empty trash…": every item in the Trash is deleted for good, after a confirmation. */
function EmptyTrash() {
  const { library, organize, notify } = useApp();
  const ui = useUi();
  return (
    <button
      type="button"
      className="scope-action pressable"
      data-empty-trash
      onClick={async () => {
        const ids = library.index.items
          .filter((i) => i.deleted_at != null && i.purged_at == null && i.type != null)
          .map((i) => i.id);
        if (!ids.length) return;
        const ok = await ui.confirm({
          title: t('trash.emptyTitle', { count: ids.length }),
          body: t('organize.purgeBody'),
          action: t('trash.emptyAction'),
          danger: true,
        });
        if (ok)
          await act(notify, () => organize.purge(ids), t('organize.purged', { count: ids.length }));
      }}
    >
      <Trash2 className="size-3.5" aria-hidden />
      {t('trash.empty')}
    </button>
  );
}

/**
 * Read later's "Unread · Read" (the design review, SR 10): the articles marked read are one click
 * away, so marking one read never loses it. `#/later` and `#/later/read`.
 */
function LaterSwitch({ route }: { route: Route }) {
  const { library, calendar } = useApp();
  const [, go] = useRoute();
  const read = route.scope.kind === 'later' && route.scope.read === true;
  const counts = useMemo(() => {
    const now = Date.now();
    return {
      unread: library.index.query({ kind: 'later' }, {}, now, calendar).length,
      read: library.index.query({ kind: 'later', read: true }, {}, now, calendar).length,
    };
  }, [library.index, calendar]);
  return (
    <Segmented<'unread' | 'read'>
      size="sm"
      label={t('later.show')}
      value={read ? 'read' : 'unread'}
      onChange={(v) =>
        go({
          ...route,
          scope: v === 'read' ? { kind: 'later', read: true } : { kind: 'later' },
          item: null,
          stack: null,
        })
      }
      options={[
        { value: 'unread', label: t('later.unread'), count: counts.unread },
        { value: 'read', label: t('later.read'), count: counts.read },
      ]}
    />
  );
}

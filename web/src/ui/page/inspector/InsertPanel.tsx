// The inspector's Insert tab (WP-10.15, ADR-0013 §3; Craft's Insert rail: "drag or click"): rows
// in each layout, text styles, dividers, a tab, links to the collection's subcollections and a
// whiteboard. A click inserts after the block in use (or at the end of the tab); dragging a
// preset onto the page drops it between the blocks it lands on.
import { useDraggable } from '@dnd-kit/core';
import { FolderOpen } from 'lucide-react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { usePage } from '../context';
import { dndId, pointerOnly } from '../dnd/state';
import { INSERT_GROUPS, INSERT_PRESETS, type InsertGroup, type InsertPreset } from './inserts';

function PresetButton({
  preset,
  label,
  props,
  dragId,
  wide,
}: {
  preset: InsertPreset;
  label?: string;
  props?: Record<string, unknown>;
  dragId?: string;
  wide?: boolean;
}) {
  const { insert } = usePage();
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: dragId ?? dndId.insert(preset.id),
    data: { type: 'insert', presetId: preset.id, props },
  });
  const Icon = props?.collection ? FolderOpen : preset.icon;
  return (
    <button
      ref={setNodeRef}
      type="button"
      data-insert={preset.id}
      data-drag-handle=""
      aria-roledescription={attributes['aria-roledescription']}
      {...pointerOnly(listeners)}
      onClick={() => void insert(preset.id, undefined, props)}
      className={cn('page-insert-item', wide && 'page-insert-wide', isDragging && 'opacity-40')}
    >
      <span className="page-insert-icon">
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 text-left">
        <span className="block truncate text-[12.5px] font-medium text-ink">
          {label ?? t(preset.label)}
        </span>
        {wide && preset.hint && (
          <span className="block truncate text-[11.5px] text-muted">{t(preset.hint)}</span>
        )}
      </span>
    </button>
  );
}

export function InsertPanel() {
  const { library } = useApp();
  const { collectionId } = usePage();
  const subs = library.index.children(collectionId);
  const link = INSERT_PRESETS.find((p) => p.id === 'link')!;
  const card = INSERT_PRESETS.find((p) => p.id === 'collection')!;
  const below = library.index.hierarchy
    .descendants(collectionId)
    .map((id) => library.index.collectionById.get(id)!)
    .filter(Boolean);
  const of = (g: InsertGroup) =>
    INSERT_PRESETS.filter((p) => p.group === g && p.id !== 'link' && p.id !== 'collection');
  return (
    <div className="space-y-5 px-4 pt-1 pb-6">
      <p className="text-[12px] leading-snug text-muted">{t('page.inspector.insertLead')}</p>
      {INSERT_GROUPS.map((g) => (
        <section key={g}>
          <h3 className="page-inspector-heading">{t(`page.insertGroup.${g}`)}</h3>
          <div
            className={cn(
              'grid gap-1.5',
              g === 'rows' || g === 'more' ? 'grid-cols-1' : 'grid-cols-2',
            )}
          >
            {of(g).map((p) => (
              <PresetButton key={p.id} preset={p} wide={g === 'rows' || g === 'more'} />
            ))}
            {g === 'more' &&
              (subs.length ? (
                subs.map((c) => (
                  <PresetButton
                    key={c.id}
                    preset={link}
                    label={t('page.insert.linkTo', { name: c.name as string })}
                    props={{ collection: c.id }}
                    dragId={`${dndId.insert('link')}:${c.id}`}
                    wide
                  />
                ))
              ) : (
                <p className="px-1 text-[12px] text-muted">
                  {t('page.insert.noSubcollectionsHint')}
                </p>
              ))}
            {g === 'more' &&
              below.map((c) => (
                <PresetButton
                  key={`card-${c.id}`}
                  preset={card}
                  label={t('page.insert.collectionOf', { name: c.name as string })}
                  props={{ size: 'm', collection_id: c.id }}
                  dragId={`${dndId.insert('collection')}:${c.id}`}
                  wide
                />
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

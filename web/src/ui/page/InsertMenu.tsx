// The insert menu of a collection page (WP-10.15; Craft's "+" and Insert): rows in their layouts,
// text styles, dividers, a tab, a link to a subcollection and a whiteboard, as menu items. The "+"
// between blocks opens it; a block's "Insert above/below" shows it as submenus.
import { FolderOpen, Rows3, Type, SeparatorHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from '@/ui/kit/menu';
import { usePage } from './context';
import { INSERT_PRESETS, type InsertGroup, type InsertPreset } from './inspector/inserts';

const GROUP_ICONS: Record<Exclude<InsertGroup, 'more'>, typeof Rows3> = {
  rows: Rows3,
  text: Type,
  dividers: SeparatorHorizontal,
};

export type InsertPick = (presetId: string, props?: Record<string, unknown>) => void;

function Item({ preset, onPick }: { preset: InsertPreset; onPick: InsertPick }) {
  const Icon = preset.icon;
  return (
    <MenuItem onSelect={() => onPick(preset.id)}>
      <Icon />
      {t(preset.label)}
    </MenuItem>
  );
}

/** The insert presets as menu items, grouped in submenus. */
export function InsertMenuItems({ onPick }: { onPick: InsertPick }) {
  const { library } = useApp();
  const { collectionId } = usePage();
  const subs = library.index.children(collectionId);
  const group = (g: Exclude<InsertGroup, 'more'>): ReactNode => {
    const Icon = GROUP_ICONS[g];
    return (
      <MenuSub key={g}>
        <MenuSubTrigger>
          <Icon />
          {t(`page.insertGroup.${g}`)}
        </MenuSubTrigger>
        <MenuSubContent>
          {INSERT_PRESETS.filter((p) => p.group === g).map((p) => (
            <Item key={p.id} preset={p} onPick={onPick} />
          ))}
        </MenuSubContent>
      </MenuSub>
    );
  };
  const more = INSERT_PRESETS.filter((p) => p.group === 'more');
  return (
    <>
      {group('rows')}
      {group('text')}
      {group('dividers')}
      <MenuSeparator />
      {more
        .filter((p) => p.id !== 'link')
        .map((p) => (
          <Item key={p.id} preset={p} onPick={onPick} />
        ))}
      <MenuSub>
        <MenuSubTrigger disabled={!subs.length}>
          <FolderOpen />
          {subs.length ? t('page.insert.link') : t('page.insert.noSubcollections')}
        </MenuSubTrigger>
        <MenuSubContent>
          {subs.map((c) => (
            <MenuItem key={c.id} onSelect={() => onPick('link', { collection: c.id })}>
              {c.name as string}
            </MenuItem>
          ))}
        </MenuSubContent>
      </MenuSub>
    </>
  );
}

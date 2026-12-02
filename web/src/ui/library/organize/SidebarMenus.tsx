// Collection and tag management from the sidebar (LIB-02, LIB-03): create, rename, reorder,
// nest, merge and delete collections; rename, merge and delete tags. Every action is the
// SaverCore rule (web/src/core/organize.ts).
import type { Row } from '@saver/extension/sync/merge';
import { tagNorm } from '@saver/extension/sync/tags';
import { MoreHorizontal, Plus } from 'lucide-react';
import { cloneElement, useRef, useState, type ReactElement } from 'react';
import type { TagName } from '@/core/scope';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { Button } from '@/ui/kit/button';
import { Switch } from '@/ui/kit/controls';
import { Dialog, DialogContent } from '@/ui/kit/dialog';
import { Tip } from '@/ui/kit/popover';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@/ui/kit/menu';
import { useUi } from '../ui-state';
import { act } from './errors';
import { renameCollection } from './rename';
import { moveCollectionTo } from '../collection_moves';
import { treeIndent } from '../tree_indent';
import { NameDialog } from './NameDialog';
import { saveRule, SmartRuleDialog } from './SmartRuleDialog';

export function NewCollectionButton({
  pill = false,
  trigger,
}: {
  pill?: boolean;
  /** A control of the caller's that opens the dialog (Home's dashed card). */
  trigger?: ReactElement<{ onClick?: () => void }>;
}) {
  const { organize, notify } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <>
      {trigger ? (
        cloneElement(trigger, { onClick: () => setOpen(true) })
      ) : pill ? (
        <Button
          variant="secondary"
          className="rounded-full pr-3.5 pl-2.5 text-[12.5px]"
          onClick={() => setOpen(true)}
        >
          <Plus className="text-mark" />
          {t('collections.new')}
        </Button>
      ) : (
        <Tip label={t('collections.new')}>
          <Button
            variant="ghost"
            size="iconSm"
            className="pressable size-6"
            aria-label={t('collections.new')}
            onClick={() => setOpen(true)}
          >
            <Plus />
          </Button>
        </Tip>
      )}
      <NameDialog
        open={open}
        onOpenChange={setOpen}
        title={t('collections.new')}
        action={t('collections.create')}
        onSubmit={async (name) => {
          let id: string | null = null;
          const ok = await act(notify, async () => (id = await organize.createCollection(name)));
          if (ok && id) location.hash = `#/c/${id}`;
          return ok;
        }}
      />
    </>
  );
}

function Dots() {
  return (
    <MenuTrigger asChild>
      <Button variant="ghost" size="iconSm" className="size-6" aria-label={t('menu.more')}>
        <MoreHorizontal />
      </Button>
    </MenuTrigger>
  );
}

export function CollectionMenu({
  collection,
  onEditIcon,
}: {
  collection: Row;
  /** Opens the icon picker ("Icon and color…", 2026-11-21) once the menu has closed. */
  onEditIcon?(): void;
}) {
  const { organize, notify, library } = useApp();
  const ui = useUi();
  const [dialog, setDialog] = useState<'rename' | 'sub' | 'smart' | null>(null);
  // The picker opens after the menu gives the focus back, or the menu's return would close it.
  const iconNext = useRef(false);
  const { index } = library;
  const name = collection.name as string;
  const smart = index.isSmart(collection.id);
  const tree = index.hierarchy;
  const parentId = tree.parentOf(collection.id);
  const siblings = index.children(parentId);
  const at = siblings.findIndex((c) => c.id === collection.id);
  const others = index.collections.filter((c) => c.id !== collection.id);
  // Move to…: the tree, the collection and everything inside it disabled (ADR-0018 §2).
  const targets = tree.ordered().filter((e) => e.row.id !== parentId);
  const grand = parentId === null ? null : tree.parentOf(parentId);
  const parentName = parentId ? (index.collectionById.get(parentId)?.name as string) : null;
  const app = { organize, notify, library };

  return (
    <>
      <Menu>
        <Dots />
        <MenuContent
          align="start"
          onCloseAutoFocus={(e) => {
            if (!iconNext.current) return;
            iconNext.current = false;
            e.preventDefault();
            onEditIcon?.();
          }}
        >
          <MenuItem onSelect={() => setDialog('rename')}>{t('collections.rename')}</MenuItem>
          {onEditIcon && (
            <MenuItem data-icon-menu onSelect={() => (iconNext.current = true)}>
              {t('sidebar.editIcon')}
            </MenuItem>
          )}
          <MenuItem onSelect={() => setDialog('sub')}>{t('collections.newSub')}</MenuItem>
          <MenuItem data-smart-menu={smart ? 'edit' : 'make'} onSelect={() => setDialog('smart')}>
            {t(smart ? 'smart.edit' : 'smart.make')}
          </MenuItem>
          {smart && (
            <MenuItem
              data-smart-menu="remove"
              onSelect={() => void saveRule(organize, notify, collection, null)}
            >
              {t('smart.remove')}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem
            disabled={at <= 0}
            onSelect={() => void act(notify, () => organize.moveCollection(collection.id, at - 1))}
          >
            {t('collections.moveUp')}
          </MenuItem>
          <MenuItem
            disabled={at < 0 || at >= siblings.length - 1}
            onSelect={() => void act(notify, () => organize.moveCollection(collection.id, at + 1))}
          >
            {t('collections.moveDown')}
          </MenuItem>
          {targets.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>{t('collections.moveTo')}</MenuSubTrigger>
              <MenuSubContent className="max-h-[320px] overflow-y-auto">
                {targets.map(({ row: p }) => (
                  <MenuItem
                    key={p.id}
                    disabled={!tree.canNest(collection.id, p.id)}
                    style={treeIndent(index, p.id)}
                    onSelect={() => void moveCollectionTo(app, collection.id, p.id)}
                  >
                    {p.name as string}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          {parentId !== null && parentName && (
            <MenuItem onSelect={() => void moveCollectionTo(app, collection.id, grand)}>
              {t('collections.moveOut', { name: parentName })}
            </MenuItem>
          )}
          {grand !== null && (
            <MenuItem onSelect={() => void moveCollectionTo(app, collection.id, null)}>
              {t('collections.topLevel')}
            </MenuItem>
          )}
          {others.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>{t('collections.mergeInto')}</MenuSubTrigger>
              <MenuSubContent>
                {others.map((o) => (
                  <MenuItem
                    key={o.id}
                    onSelect={async () => {
                      const ok = await ui.confirm({
                        title: t('collections.mergeTitle', { from: name, to: o.name as string }),
                        body: t('collections.mergeBody'),
                        action: t('collections.merge'),
                      });
                      if (ok)
                        await act(
                          notify,
                          () => organize.mergeCollection(collection.id, o.id),
                          t('collections.merged', { name: o.name as string }),
                        );
                    }}
                  >
                    {o.name as string}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          <MenuSeparator />
          <MenuItem
            danger
            onSelect={async () => {
              const ok = await ui.confirm({
                title: t('collections.deleteTitle', { name }),
                body: t('collections.deleteBody'),
                action: t('collections.delete'),
                danger: true,
              });
              if (ok)
                await act(
                  notify,
                  () => organize.deleteCollection(collection.id),
                  t('collections.deleted', { name }),
                );
            }}
          >
            {t('collections.delete')}
          </MenuItem>
        </MenuContent>
      </Menu>
      <NameDialog
        open={dialog === 'rename'}
        onOpenChange={(o) => setDialog(o ? 'rename' : null)}
        title={t('collections.rename')}
        initial={name}
        action={t('collections.renameAction')}
        onSubmit={(n) => renameCollection(organize, notify, collection.id, name, n)}
      />
      <SmartRuleDialog
        open={dialog === 'smart'}
        onOpenChange={(o) => setDialog(o ? 'smart' : null)}
        collection={collection}
      />
      <NameDialog
        open={dialog === 'sub'}
        onOpenChange={(o) => setDialog(o ? 'sub' : null)}
        title={t('collections.newSubIn', { name })}
        action={t('collections.create')}
        onSubmit={(n) => act(notify, () => organize.createCollection(n, collection.id))}
      />
    </>
  );
}

export function TagMenu({ tag }: { tag: TagName }) {
  const { organize, notify, library } = useApp();
  const ui = useUi();
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const [withRules, setWithRules] = useState(false);
  const others = library.index.tagNames().filter((n) => n.norm !== tag.norm);
  const rules = library.rules.filter(
    (r) => r.deleted_at == null && tagNorm(String(r.tag)) === tag.norm,
  );
  return (
    <>
      <Menu>
        <Dots />
        <MenuContent align="start">
          <MenuItem onSelect={() => setDialog('rename')}>{t('tags.rename')}</MenuItem>
          {others.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>{t('tags.mergeInto')}</MenuSubTrigger>
              <MenuSubContent>
                {others.map((o) => (
                  <MenuItem
                    key={o.norm}
                    onSelect={async () => {
                      const ok = await ui.confirm({
                        title: t('tags.mergeTitle', { from: tag.display, to: o.display }),
                        body: t('tags.mergeBody'),
                        action: t('tags.merge'),
                      });
                      if (ok)
                        await act(
                          notify,
                          () => organize.mergeTags([tag.norm, o.norm], o.display),
                          t('tags.merged', { name: o.display }),
                        );
                    }}
                  >
                    {o.display}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          <MenuSeparator />
          <MenuItem danger onSelect={() => setDialog('delete')}>
            {t('tags.delete')}
          </MenuItem>
        </MenuContent>
      </Menu>
      <NameDialog
        open={dialog === 'rename'}
        onOpenChange={(o) => setDialog(o ? 'rename' : null)}
        title={t('tags.rename')}
        description={t('tags.renameBody', { count: tag.count })}
        initial={tag.display}
        action={t('tags.renameAction')}
        onSubmit={(n) => act(notify, () => organize.renameTag(tag.norm, n))}
      />
      <Dialog open={dialog === 'delete'} onOpenChange={(o) => setDialog(o ? 'delete' : null)}>
        <DialogContent
          title={t('tags.deleteTitle', { name: tag.display })}
          description={t('tags.deleteBody', { count: tag.count })}
        >
          {rules.length > 0 && (
            <label className="mt-3 flex items-center gap-2 text-[13px]">
              <Switch checked={withRules} onCheckedChange={setWithRules} />
              {t('tags.deleteRules', { count: rules.length })}
            </label>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
            <Button
              variant="danger"
              onClick={async () => {
                setDialog(null);
                await act(
                  notify,
                  () => organize.deleteTag(tag.norm, withRules),
                  t('tags.deleted', { name: tag.display }),
                );
              }}
            >
              {t('tags.delete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// "Move into notebook" in a text block's menu (the user, 2026-11-29: "This should be wrapped in a
// block. Group items by blocks: i.e. enter notes"): the loose lines around the block (it and the
// text blocks next to it, up to the first block that is not text) become one page, as Markdown in
// their order, of a new notebook in their place or of a notebook already on this tab, and leave
// the page, in one undo step (core/page/notebook.ts moveTextIntoNotebook): one page per section
// when the lines have section labels (2026-11-29: "Have pages. Name pages.").
import { BookOpen, Plus } from 'lucide-react';
import { useRef } from 'react';
import type { Block } from '@/core/page/model';
import {
  isNotebook,
  moveTextIntoNotebook,
  notebookPages,
  pageName,
  textRunAround,
} from '@/core/page/notebook';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger } from '@/ui/kit/menu';
import { openOnShow } from './blocks/NotebookBlock';
import { usePage } from './context';
import { offerPageUndo, undoTag } from './undo_toast';

/** A notebook's name in a menu: "Notebook · <its first page>". */
export function notebookTitle(page: Parameters<typeof notebookPages>[0], block: Block): string {
  const first = notebookPages(page, block.id)[0];
  const name = first ? pageName(first) : null;
  return name ? t('page.notebook.named', { name }) : t('page.insert.notebook');
}

export function MoveIntoNotebookItems({ block }: { block: Block }) {
  const ctx = usePage();
  const { account, organize, notify } = useApp();
  const pageRef = useRef(ctx.page);
  pageRef.current = ctx.page;
  const { page } = ctx;
  const siblings = block.parent ? (page.byId.get(block.parent)?.children ?? []) : page.blocks;
  const lines = textRunAround(siblings, block.id);
  if (!lines.length) return null;
  const notebooks = siblings.filter(isNotebook);
  const move = (target?: Block) =>
    void ctx.run(async (editor) => {
      const tag = undoTag('move-into-notebook');
      const out = await moveTextIntoNotebook(
        { editor, account, organize, collectionId: ctx.collectionId, page: () => pageRef.current },
        lines.map((b) => b.id),
        target?.id,
        // Pages before a first label are named after the tab, or the collection on the body.
        (ctx.collection?.name as string | undefined) ?? null,
        tag,
      );
      openOnShow(out.blockId, out.pageId);
      ctx.markFresh(out.blockId);
      // Undo in the toast; undone by it, ⌘Z or the page's button, the toast says so (round 2).
      offerPageUndo(notify, editor, tag, {
        message:
          out.pageIds.length > 1
            ? t('page.notebook.movedPages', { lines: lines.length, count: out.pageIds.length })
            : t('page.notebook.moved', {
                count: lines.length,
                name: target ? notebookTitle(pageRef.current, target) : t('page.notebook.newName'),
              }),
        undo: () => ctx.run((ed) => ed.undoTagged(tag)),
      });
      return out;
    });
  return (
    <MenuSub>
      <MenuSubTrigger data-move-into-notebook="">
        <BookOpen />
        {t('page.block.moveIntoNotebook', { count: lines.length })}
      </MenuSubTrigger>
      <MenuSubContent>
        <MenuItem onSelect={() => move()} data-move-into-notebook-new="">
          <Plus />
          {t('page.block.newNotebook')}
        </MenuItem>
        {notebooks.map((nb) => (
          <MenuItem key={nb.id} onSelect={() => move(nb)}>
            <BookOpen />
            {notebookTitle(page, nb)}
          </MenuItem>
        ))}
      </MenuSubContent>
    </MenuSub>
  );
}

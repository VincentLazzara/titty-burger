// The notebook's drag handle (WP-10.25, 07 §4.7): a grip in the sheet's left gutter beside the
// block under the pointer. Dragging it moves the whole block (a line, a list, a picture or a
// sketch) through ProseMirror's own drop, so undo and the Markdown writer see one move; a click
// selects the block, and ⌘⇧↑ / ⌘⇧↓ then move it from the keyboard. Our own small handle:
// @tiptap/extension-drag-handle-react 3.32.0 is old enough, but it needs the Yjs collaboration
// packages as peers, which notes do not use.
import { NodeSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';
import { GripVertical } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '@/messages/t';
import { cn } from '@/lib/cn';
import { pressableScale } from '@/ui/kit/pressable';

interface Spot {
  pos: number;
  top: number;
}

/** The top-level block at a point of the editor, as its position. */
export function blockAt(editor: Editor, left: number, top: number): number | null {
  const { view } = editor;
  const hit = view.posAtCoords({ left, top });
  if (!hit) return null;
  const doc = view.state.doc;
  const at = hit.inside >= 0 ? hit.inside : hit.pos;
  const $at = doc.resolve(Math.min(at, doc.content.size));
  if ($at.depth > 0) return $at.before(1);
  return doc.nodeAt(at) ? at : null;
}

export function DragHandle({
  editor,
  sheet,
}: {
  editor: Editor;
  /** The element the handle is placed in (positioned, around the editor). */
  sheet: RefObject<HTMLElement | null>;
}) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const dragging = useRef(false);

  useEffect(() => {
    const host = sheet.current;
    if (!host || editor.isDestroyed) return;
    const content = editor.view.dom;
    const place = (e: MouseEvent) => {
      if (dragging.current || !editor.isEditable) return;
      const box = content.getBoundingClientRect();
      // Over the gutter, the block level with the pointer.
      const x = Math.min(Math.max(e.clientX, box.left + 4), box.right - 4);
      const pos = blockAt(editor, x, e.clientY);
      if (pos === null) return setSpot(null);
      const dom = editor.view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return setSpot(null);
      const r = dom.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(dom).lineHeight) || 28;
      const hostBox = host.getBoundingClientRect();
      setSpot({ pos, top: r.top - hostBox.top + host.scrollTop + Math.min(r.height, line) / 2 });
    };
    const hide = () => !dragging.current && setSpot(null);
    host.addEventListener('mousemove', place);
    host.addEventListener('mouseleave', hide);
    content.addEventListener('keydown', hide);
    return () => {
      host.removeEventListener('mousemove', place);
      host.removeEventListener('mouseleave', hide);
      content.removeEventListener('keydown', hide);
    };
  }, [editor, sheet]);

  if (!spot || !editor.isEditable) return null;

  const select = () => {
    const { state, view } = editor;
    if (spot.pos >= state.doc.content.size) return null;
    const sel = NodeSelection.create(state.doc, spot.pos);
    view.dispatch(state.tr.setSelection(sel));
    return sel;
  };

  return (
    <button
      type="button"
      className={cn('nb-handle', pressableScale)}
      style={{ top: spot.top }}
      draggable
      aria-label={t('notebook.dragHandle')}
      data-drag-grip=""
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => {
        select();
        editor.commands.focus(undefined, { scrollIntoView: false });
      }}
      onDragStart={(e) => {
        const sel = select();
        if (!sel) return;
        dragging.current = true;
        const { view } = editor;
        const slice = sel.content();
        const { dom, text } = view.serializeForClipboard(slice);
        e.dataTransfer.clearData();
        e.dataTransfer.setData('text/html', dom.innerHTML);
        e.dataTransfer.setData('text/plain', text);
        e.dataTransfer.effectAllowed = 'move';
        const node = view.nodeDOM(spot.pos);
        if (node instanceof HTMLElement) e.dataTransfer.setDragImage(node, 0, 0);
        view.dragging = { slice, move: true };
      }}
      onDragEnd={() => {
        dragging.current = false;
        editor.view.dragging = null;
        setSpot(null);
      }}
    >
      <GripVertical aria-hidden className="size-4" strokeWidth={1.8} />
    </button>
  );
}

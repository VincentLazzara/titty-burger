// The one renderer of block rows (a1-catalog, round 3): "/" (editor/SlashMenu.tsx, on a page and
// in a notebook) and the Add block menu draw their lists with it, so a row looks and reads the same
// everywhere: an icon and one word, a muted Markdown key, "›" when it lists names, and a tip on
// hover (400 ms) that is also the row's aria-description. With nothing typed the rows sit under
// their group headings (role=group); filtered, they are one list and each says its group in a
// muted tag. The list never takes the focus: its owner (the editor, or a menu's filter) keeps it
// and names the active row with aria-activedescendant (optionId).
import { ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import type { BlockItem, OptionGroup } from './blockItems';

/** The DOM id of a row in the list `listId` (its owner's aria-activedescendant). */
export const optionId = (listId: string, item: { id: string }) => `${listId}-${item.id}`;

const groupName = (group: OptionGroup) => t(`page.add.group.${group}`);
/** Groups whose name says nothing about a row, so a filtered row shows no tag for them. */
const UNTAGGED: ReadonlySet<OptionGroup> = new Set(['basic', 'more']);

export function BlockOptions<T extends BlockItem>({
  id,
  label,
  items,
  grouped,
  active,
  onActive,
  onPick,
  className,
  style,
}: {
  /** The listbox's id, which its owner names in aria-controls. */
  id: string;
  /** The listbox's name. */
  label: string;
  items: readonly T[];
  /** Under group headings (nothing typed), or one list with each row's group as a tag. */
  grouped: boolean;
  active: number;
  onActive(index: number): void;
  onPick(item: T): void;
  className?: string;
  style?: CSSProperties;
}) {
  const list = useRef<HTMLDivElement>(null);

  // The active row stays in view.
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active, items]);

  const row = (item: T, i: number) => {
    const Icon = item.icon;
    // Filtered, a row says what it is ("Wave" is a divider, "Cafés" a subcollection).
    const tag = grouped
      ? undefined
      : (item.tag ?? (UNTAGGED.has(item.group) ? undefined : groupName(item.group)));
    const option = (
      <div
        key={item.id}
        role="option"
        id={optionId(id, item)}
        aria-selected={i === active}
        aria-description={item.tip}
        data-index={i}
        data-active={i === active ? '' : undefined}
        data-option={item.id}
        data-insert={item.action.type === 'open' ? undefined : item.preset}
        className="page-slash-item"
        onPointerMove={() => i !== active && onActive(i)}
        onClick={() => onPick(item)}
      >
        <span className="page-slash-icon" aria-hidden>
          {Icon ? (
            <Icon className="size-4" strokeWidth={1.9} />
          ) : (
            <span className="page-swatch-dot" data-tone={item.tone} />
          )}
        </span>
        <span className="page-slash-label">{item.label}</span>
        {item.kbd ? (
          <kbd className="page-slash-kbd">{item.kbd}</kbd>
        ) : (
          tag && <span className="page-slash-tag">{tag}</span>
        )}
        {item.children && <ChevronRight className="page-slash-more" aria-hidden />}
      </div>
    );
    return item.tip ? (
      <Tip key={item.id} label={item.tip} side="right">
        {option}
      </Tip>
    ) : (
      option
    );
  };

  let rows: ReactNode;
  if (grouped) {
    // Each run of one group under its heading.
    const runs: { group: OptionGroup; rows: ReactNode[] }[] = [];
    items.forEach((item, i) => {
      const last = runs.at(-1);
      if (last?.group === item.group) last.rows.push(row(item, i));
      else runs.push({ group: item.group, rows: [row(item, i)] });
    });
    rows = runs.map((run, n) => {
      const heading = `${id}-group-${n}`;
      return (
        <div key={heading} role="group" aria-labelledby={heading}>
          <div id={heading} role="presentation" className="page-slash-group">
            {groupName(run.group)}
          </div>
          {run.rows}
        </div>
      );
    });
  } else {
    rows = items.map(row);
  }

  return (
    <>
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label={label}
        className={cn('page-slash-list', className)}
        style={style}
      >
        {rows}
      </div>
      {items.length === 0 && (
        <p className="page-slash-none" role="status">
          {t('page.add.none')}
        </p>
      )}
    </>
  );
}

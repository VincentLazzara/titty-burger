// Menus (WP-10.3; C4): an item may carry an icon in a fixed column and a shortcut hint at its
// right end (↵, F, ⌫), in mono, muted.
import { ContextMenu as C, DropdownMenu as M } from 'radix-ui';
import { cloneElement, isValidElement, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

const content =
  'pop-in z-[60] min-w-[196px] overflow-hidden rounded-xl border border-line/70 bg-surface p-1.5 text-[13px] text-ink shadow-(--panel-shadow)';
const item =
  'relative flex cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-1.5 outline-none transition-colors duration-(--dur-fast) data-[highlighted]:bg-ink/6 data-[disabled]:opacity-45 [&_svg]:size-4 [&_svg]:text-muted';

/** What an item may add around its label (C4). */
export interface ItemDecor {
  /** Drawn in a fixed 16 px column before the label. */
  icon?: ReactNode;
  /** A key hint at the item's right end ("↵", "F", "⌘⌫"). */
  shortcut?: string;
}

/** The label of an item with its icon column and shortcut hint. */
export function ItemBody({ icon, shortcut, children }: ItemDecor & { children?: ReactNode }) {
  return (
    <>
      {icon !== undefined && (
        <span aria-hidden className="grid size-4 shrink-0 place-items-center text-muted">
          {icon}
        </span>
      )}
      {children}
      {shortcut && (
        <kbd
          aria-hidden
          className="ml-auto pl-5 font-mono text-[11px] font-normal tracking-[0.04em] text-muted"
        >
          {shortcut}
        </kbd>
      )}
    </>
  );
}

/**
 * An item's children with its icon and hint. With `asChild` Radix's Slot needs one element, so the
 * decoration goes inside that element (an `<a>` for "Open the source") instead of around it.
 */
function decorated(asChild: boolean | undefined, decor: ItemDecor, children: ReactNode): ReactNode {
  if (!asChild) return <ItemBody {...decor}>{children}</ItemBody>;
  if (decor.icon === undefined && !decor.shortcut) return children;
  if (!isValidElement<{ children?: ReactNode }>(children)) return children;
  return cloneElement(
    children,
    undefined,
    <ItemBody {...decor}>{children.props.children}</ItemBody>,
  );
}

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;
export const MenuSub = M.Sub;

/** A menu's panel. `container`: where it is drawn when not on the body (inside a modal dialog). */
export function MenuContent({
  className,
  container,
  ...props
}: ComponentPropsWithoutRef<typeof M.Content> & { container?: HTMLElement | null }) {
  return (
    <M.Portal container={container ?? undefined}>
      <M.Content sideOffset={6} className={cn(content, className)} {...props} />
    </M.Portal>
  );
}

export function MenuItem({
  className,
  danger,
  icon,
  shortcut,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof M.Item> & { danger?: boolean } & ItemDecor) {
  return (
    <M.Item className={cn(item, danger && 'text-danger [&_svg]:text-danger', className)} {...props}>
      {decorated(props.asChild, { icon, shortcut }, children)}
    </M.Item>
  );
}

export function MenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof M.CheckboxItem>) {
  return (
    <M.CheckboxItem className={cn(item, 'pl-7', className)} {...props}>
      <M.ItemIndicator className="absolute left-2 inline-flex size-3.5 items-center justify-center">
        <span className="size-1.5 rounded-full bg-ink" />
      </M.ItemIndicator>
      {children}
    </M.CheckboxItem>
  );
}

export const MenuRadioGroup = M.RadioGroup;

/** A choice among several, marked when chosen; with an icon column and a key hint like any item. */
export function MenuRadioItem({
  className,
  icon,
  shortcut,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof M.RadioItem> & ItemDecor) {
  return (
    <M.RadioItem className={cn(item, 'pr-7', className)} {...props}>
      <ItemBody icon={icon} shortcut={shortcut}>
        {children}
      </ItemBody>
      <M.ItemIndicator className="absolute right-2.5 inline-flex size-3.5 items-center justify-center">
        <span className="size-1.5 rounded-full bg-ink" />
      </M.ItemIndicator>
    </M.RadioItem>
  );
}

export function MenuSeparator() {
  return <M.Separator className="my-1 h-px bg-line" />;
}

export function MenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof M.Label>) {
  return <M.Label className={cn('px-2 py-1 text-[12px] text-muted', className)} {...props} />;
}

export function MenuSubTrigger({
  className,
  icon,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof M.SubTrigger> & Pick<ItemDecor, 'icon'>) {
  return (
    <M.SubTrigger className={cn(item, className)} {...props}>
      <ItemBody icon={icon}>{children}</ItemBody>
    </M.SubTrigger>
  );
}

export function MenuSubContent({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof M.SubContent>) {
  // No wider than the room on the side it opens to: on a phone neither side of a menu has its
  // 196 px, and a block's "Insert below" list opened cut off at the left (review of round 2,
  // e2e:web_touch_targets). Its words wrap there instead.
  return (
    <M.Portal>
      <M.SubContent
        className={cn(
          content,
          'max-h-[320px] max-w-(--radix-dropdown-menu-content-available-width) min-w-[min(196px,var(--radix-dropdown-menu-content-available-width))] overflow-y-auto',
          className,
        )}
        {...props}
      />
    </M.Portal>
  );
}

export const ContextMenu = C.Root;
export const ContextMenuTrigger = C.Trigger;

export function ContextMenuContent({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof C.Content>) {
  return (
    <C.Portal>
      <C.Content className={cn(content, className)} {...props} />
    </C.Portal>
  );
}

export function ContextMenuItem({
  className,
  danger,
  icon,
  shortcut,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof C.Item> & { danger?: boolean } & ItemDecor) {
  return (
    <C.Item className={cn(item, danger && 'text-danger [&_svg]:text-danger', className)} {...props}>
      {decorated(props.asChild, { icon, shortcut }, children)}
    </C.Item>
  );
}

export function ContextMenuSeparator() {
  return <C.Separator className="my-1 h-px bg-line" />;
}

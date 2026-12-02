// A sidebar list as one Tab stop (audit AU-1 follow-up: on a real library the tag list was about
// 180 of the sidebar's 200 Tab stops, a link and a "More" button per tag). Tab reaches one row's
// link: the current place, else the last one used, else the first. ↑ and ↓ move between the
// rows, Home and End go to the first and the last, → goes to the row's "More" button and ← back
// to its link. Escape on "More" goes back too. Nothing else changes: Return opens the link, and
// the pointer works as before.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const rowsOf = (list: HTMLElement) =>
  [...list.querySelectorAll<HTMLElement>(':scope > li')].filter((li) =>
    li.querySelector('a[href]'),
  );
const linkOf = (li: Element) => li.querySelector<HTMLElement>('a[href]');
const moreOf = (li: Element) => li.querySelector<HTMLElement>('.sb-menu button');

export function useRovingList(list: RefObject<HTMLElement | null>, on: boolean): void {
  const last = useRef<string | null>(null);

  // After every render: one link in the Tab order, no "More" button.
  useLayoutEffect(() => {
    const el = list.current;
    if (!on || !el) return;
    const apply = () => {
      const rows = rowsOf(el);
      const current =
        rows.find((li) => linkOf(li)?.getAttribute('aria-current') === 'page') ??
        rows.find((li) => linkOf(li)?.getAttribute('href') === last.current) ??
        rows[0];
      for (const li of rows) {
        const link = linkOf(li)!;
        const want = li === current ? 0 : -1;
        if (link.tabIndex !== want) link.tabIndex = want;
        const more = moreOf(li);
        if (more && more.tabIndex !== -1) more.tabIndex = -1;
      }
    };
    apply();
    if (typeof MutationObserver !== 'function') return;
    // Menus mount their trigger again when they arm; rows come and go with the tags.
    const watch = new MutationObserver(apply);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  });

  useEffect(() => {
    const el = list.current;
    if (!on || !el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const li = target?.closest('li');
      if (!li || li.parentElement !== el) return;
      const rows = rowsOf(el);
      const at = rows.indexOf(li);
      if (at < 0) return;
      const onMore = target === moreOf(li);
      const go = (row: Element | undefined) => {
        const link = row && linkOf(row);
        if (!link) return;
        e.preventDefault();
        last.current = link.getAttribute('href');
        for (const r of rows) linkOf(r)!.tabIndex = r === row ? 0 : -1;
        link.focus();
      };
      switch (e.key) {
        case 'ArrowDown':
          return go(rows[at + 1]);
        case 'ArrowUp':
          return go(rows[at - 1]);
        case 'Home':
          return go(rows[0]);
        case 'End':
          return go(rows.at(-1));
        case 'ArrowRight':
          if (onMore) return;
          {
            const more = moreOf(li);
            if (!more) return;
            e.preventDefault();
            more.focus();
          }
          return;
        case 'ArrowLeft':
        case 'Escape':
          if (onMore) go(li);
          return;
      }
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [list, on]);
}

// Arrow keys across a grid of choices (WP-10.15: the style gallery, swatches and image grids).
// The grid's cells are its `[data-grid-cell]` buttons in reading order; the columns are counted
// from where they sit, so the keys follow whatever the grid wraps to at this width. In a radio
// group (font, separator, card style) the keys also check the choice they reach, as the ARIA radio
// pattern does; in a grid of buttons they only move focus.
import type { KeyboardEvent } from 'react';

export function gridKeys(e: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(e.key) || e.altKey || e.metaKey || e.ctrlKey) return;
  const cells = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-grid-cell]')].filter(
    (c) => !c.hasAttribute('disabled'),
  );
  const at = cells.findIndex((c) => c === document.activeElement);
  if (at < 0 || cells.length === 0) return;
  const top = cells[0].offsetTop;
  const wrap = cells.findIndex((c) => c.offsetTop !== top);
  const cols = wrap < 0 ? cells.length : Math.max(1, wrap);
  let next = at;
  if (e.key === 'ArrowLeft') next = at - 1;
  else if (e.key === 'ArrowRight') next = at + 1;
  else if (e.key === 'ArrowUp') next = at - cols;
  else if (e.key === 'ArrowDown') next = at + cols;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = cells.length - 1;
  if (next < 0 || next >= cells.length) return;
  e.preventDefault();
  cells[next].focus();
  if (cells[next].getAttribute('role') === 'radio') cells[next].click();
}

// A collection page keeps its height while something is dragged on it (2026-11-29). A drag's
// preview reflows the page (a short row that fills its width gets shorter as a second card
// joins it, layouts.ts fillLine); at the bottom of the scroll, a page that gets shorter clamps
// the scroll, and the whole page jumps under the pointer, with the row header or the slot the
// user aims at (e2e web_collection_page: a drop meant for a header landed 50 px off). So for the
// drag the page is at least as tall as when it began; growing taller is fine.
//
// Each field of the page (a row's cards, "Everything else", a read-down section: ItemField's
// root, `data-field`) is held the same way (round 2 review, 2026-11-29). A card dragged out of a
// short row makes that row lay itself out again: a masonry row of two cards was 405 px high, the
// one card left a 203 px feature card. The rows below rose under a resting pointer; the
// collection card block under the row aimed at came under it and took the drop, the placeholder
// went home, the row grew back, and so on, about 7 times a second, and a release could move the
// card into the subcollection (e2e web_short_rows, "a drag out of a short masonry row"). A field
// that never gets shorter during the drag keeps whatever is below it still; the one the
// placeholder joins may grow, which moves only what is below the pointer.

/** Holds the page's height and each of its fields' until the returned function lets them go. */
export function holdPageHeight(collectionId: string): () => void {
  const doc = document.querySelector<HTMLElement>(`[data-page="${CSS.escape(collectionId)}"]`);
  const root = doc?.closest<HTMLElement>('.page-root') ?? doc;
  if (!root) return () => {};
  const held = [root, ...root.querySelectorAll<HTMLElement>('[data-field]')];
  // Every height is read before any is written: one layout, not one per field.
  const heights = held.map((el) => el.offsetHeight);
  const was = held.map((el) => el.style.minHeight);
  held.forEach((el, i) => (el.style.minHeight = `${heights[i]}px`));
  return () => held.forEach((el, i) => (el.style.minHeight = was[i]));
}

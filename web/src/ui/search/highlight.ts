// Matched words in the results (07 §4.3): the words of the typed text are marked in the cards'
// text with the CSS Custom Highlight API (`::highlight(saver-search)`, accent at 20 %), so the
// card faces need no markup of their own. A browser without the API shows no marks.
import { useEffect, type RefObject } from 'react';
import { words } from '@/core/text';

const NAME = 'saver-search';

type HighlightApi = {
  highlights?: Map<string, unknown>;
};

/** The [start, end) ranges in `text` where a word starts with one of `terms`. */
export function matchRanges(text: string, terms: string[]): [number, number][] {
  if (!terms.length) return [];
  const out: [number, number][] = [];
  const lower = text.toLowerCase();
  const re = /[\p{L}\p{N}]+/gu;
  for (const m of lower.matchAll(re)) {
    const word = m[0];
    const hit = terms.find((term) => word.startsWith(term));
    if (hit) out.push([m.index, m.index + hit.length]);
  }
  return out;
}

export function useSearchHighlight(root: RefObject<HTMLElement | null>, text: string) {
  useEffect(() => {
    const api = (globalThis.CSS as unknown as HighlightApi | undefined)?.highlights;
    const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown })
      .Highlight;
    const el = root.current;
    if (!api || !Highlight || !el) return;
    const terms = words(text);
    if (!terms.length) {
      api.delete(NAME);
      return;
    }
    let frame = 0;
    const paint = () => {
      frame = 0;
      const ranges: Range[] = [];
      for (const card of el.querySelectorAll('[data-item]')) {
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const [a, b] of matchRanges(node.nodeValue ?? '', terms)) {
            const r = document.createRange();
            r.setStart(node, a);
            r.setEnd(node, b);
            ranges.push(r);
          }
        }
      }
      api.set(NAME, new Highlight(...ranges));
    };
    paint();
    // Virtualized cards come and go as the grid scrolls.
    const mo = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(paint);
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(frame);
      api.delete(NAME);
    };
  }, [root, text]);
}

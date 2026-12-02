// Serendipity's hand (WP-10.9): each item's place comes from its id and a seed, so the same seed
// deals the same hand, and an item that leaves (trashed, archived) takes only its own card with it.

/** A number for an id under a seed: FNV-1a over the id, seeded, then mixed. */
function rank(id: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The first `size` items in an order set by `seed`: the same seed, the same hand. */
export function hand<T extends { id: string }>(
  list: readonly T[],
  seed: number,
  size: number,
): T[] {
  return list
    .map((item) => ({ item, r: rank(item.id, seed) }))
    .sort((a, b) => a.r - b.r || (a.item.id < b.item.id ? -1 : 1))
    .slice(0, size)
    .map((x) => x.item);
}

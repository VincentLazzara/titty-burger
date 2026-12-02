// Links into the web library (WP-10.61 review). The library keeps its routes in the hash, and an
// `item` query on Home opens that item over it (web/src/ui/route.ts), so a link works whatever the
// library shows. The address is a build constant (vite.config.ts); without one there is no link.

const built = typeof __LIBRARY_URL__ === 'string' ? __LIBRARY_URL__ : '';

/** The web library's address in this build; '' when it has none. */
export function builtLibraryUrl(): string {
  return built;
}

/** The item in the web library; null when this build has no library address. */
export function libraryItemUrl(itemId: string, base: string = built): string | null {
  const root = base.replace(/\/+$/, '');
  if (!root || !itemId) return null;
  return `${root}/#/?item=${encodeURIComponent(itemId)}`;
}

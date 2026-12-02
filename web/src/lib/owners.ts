// Who owns which file of web/src in round 11 (07 §10), so the source audits (motion tokens, native
// titles) can report what is left by track and fail only for the track that runs them. Paths are
// relative to web/src. styles.css is shared: its sections are owned by heading (STYLE_SECTIONS).

export type Track = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I';

const FILES: [RegExp, Track][] = [
  // I first where it carves an exception out of another track's folder.
  [/^ui\/page\/inspector\/StylePanel\.tsx$/, 'G'],
  [/^ui\/kit\//, 'I'],
  [/^styles\/dock\.css$/, 'I'],
  [/^ui\/app\/(toasts|screens)\.tsx$/, 'I'],
  [/^ui\/settings\/(SettingsSheet|SettingsSection|CutoutSettings|CutoutStatus)\.tsx$/, 'I'],
  [/^ui\/library\/(SyncStatus|ConfirmDialog|SignOutDialog|AttentionPanel)\.tsx$/, 'I'],
  [
    /^ui\/page\/(CollectionPage|PageDock|PageHeader|TabsBar|RestSection|BlockList|InlineText|InsertMenu|MoveToRow|nav|rules|context|controller)\.tsx?$/,
    'I',
  ],
  [/^ui\/page\/(blocks|board|inspector)\//, 'I'],
  [/^ui\/page\/items\/(LookControls|toolbar_fit)\.tsx?$/, 'I'],
  [/^lib\//, 'I'],
  // A: shell, Home, sidebar search.
  [/^ui\/route\.ts$/, 'A'],
  [/^ui\/app\/App\.tsx$/, 'A'],
  [
    /^ui\/library\/(LibraryScreen|Sidebar|SearchBar|ScopeHeader|PinnedStrip|body|counts|cover|shuffle|useServerSearch|useViewport)\.tsx?$/,
    'A',
  ],
  [/^ui\/library\/organize\/(SidebarMenus|shortcuts)\.tsx?$/, 'A'],
  [/^ui\/views\/CollectionsView\.tsx$/, 'A'],
  [/^ui\/(home|search)\//, 'A'],
  [/^core\/colors\.ts$/, 'A'],
  [/^styles\/home\.css$/, 'A'],
  // B: card faces.
  [/^ui\/library\/(Card|CardHoverBar|media|marks|format)\.tsx?$/, 'B'],
  [/^ui\/faces\//, 'B'],
  [/^ui\/page\/items\/(Tile|handlers)\.tsx?$/, 'B'],
  [/^styles\/faces\.css$/, 'B'],
  // C: layouts and the Display panel.
  [/^ui\/library\/(Masonry|layout)\.tsx?$/, 'C'],
  [/^ui\/views\/(ListView|FilmView|TimelineView|film-strip-card)\.tsx$/, 'C'],
  [/^ui\/(layout|display)\//, 'C'],
  [/^core\/page\/layouts\.ts$/, 'C'],
  [/^ui\/page\/items\/(ItemField|geometry|slide|viewport)\.tsx?$/, 'C'],
  [/^styles\/layout\.css$/, 'C'],
  // D: selection, drag and stacks.
  [/^core\/stacks\.ts$/, 'D'],
  [/^data\/(stacks|library)\.ts$/, 'D'],
  [/^ui\/library\/(drag|stacks)\//, 'D'],
  [/^ui\/library\/organize\/(ItemContextMenu|BatchBar)\.tsx$/, 'D'],
  [/^ui\/page\/dnd\//, 'D'],
  [/^styles\/stacks\.css$/, 'D'],
  // E: notebooks.
  [/^ui\/library\/Overlay\.tsx$/, 'E'],
  [/^ui\/library\/organize\/ItemDock\.tsx$/, 'E'],
  [/^ui\/content\/MediaPane\.tsx$/, 'E'],
  [/^ui\/library\/organize\/(NoteEditor|note_saver)\.tsx?$/, 'E'],
  [/^ui\/(notebook|page\/editor)\//, 'E'],
  [/^core\/notes\//, 'E'],
  // F: auctions, alerts, push.
  [/^ui\/content\/(ShoppingViews|TierPicker|ListingPanel|OpinionPanels)\.tsx$/, 'F'],
  [/^ui\/library\/(HouseBadge|house|listing)\.tsx?$/, 'F'],
  [/^core\/urgency\.ts$/, 'F'],
  [/^ui\/(auctions|alerts)\//, 'F'],
  [/^sw\/push\.ts$/, 'F'],
  [/^prefs\/db\.ts$/, 'F'],
  [/^styles\/auctions\.css$/, 'F'],
  // G: collection look.
  [/^core\/page\/(style|faces)\.ts$/, 'G'],
  [/^ui\/page\/(PageBackdrop|look)\.tsx?$/, 'G'],
  [/^ui\/page\/style\//, 'G'],
  [/^ui\/look\//, 'G'],
  [/^data\/page_styles\.ts$/, 'G'],
  [/^ui\/settings\/CollectionStyle\.tsx$/, 'G'],
  [/^styles\/looks\.css$/, 'G'],
  // H: capture, synced prefs, app.
  [/^prefs\/(prefs|theme|synced)\.ts$/, 'H'],
  [/^ui\/app\/(SignedIn|context|InstallItem)\.tsx$/, 'H'],
  [/^ui\/capture\//, 'H'],
  [/^data\/(drafts|capture)\.ts$/, 'H'],
  [/^ui\/library\/organize\/QuickNote\.tsx$/, 'H'],
  [/^sw\/sw\.ts$/, 'H'],
  [/^main\.tsx$/, 'H'],
  [/^styles\/capture\.css$/, 'H'],
];

/** The track that owns a web/src file, or null for a file nobody claimed (07 §10, last line). */
export function ownerOf(path: string): Track | null {
  for (const [re, track] of FILES) if (re.test(path)) return track;
  return null;
}

/**
 * styles.css sections by the first words of their heading comment; a heading not listed belongs
 * to the section above it (07 §10, column "styles.css sections").
 */
export const STYLE_SECTIONS: [string, Track][] = [
  ['Design tokens', 'I'],
  ['Living cards', 'B'],
  ['The card the keyboard is on', 'I'],
  ['Catalog cards', 'B'],
  ['The hover bar', 'B'],
  ['The masonry grid', 'C'],
  ['Film frames', 'C'],
  ['Small controls press in', 'I'],
  ['Collection pages', 'I'],
  ['A container’s items', 'C'],
  ["A container's items", 'C'],
  ['"Everything is in a row"', 'I'],
  ['Strips that scroll sideways', 'C'],
  ['The card under the pointer while it moves', 'D'],
  ['Under the rows', 'I'],
  ['Page styles', 'G'],
  ['Page text', 'E'],
];

/** The owner of each line of styles.css (index 0 is line 1). */
export function styleLineOwners(css: string): (Track | null)[] {
  const lines = css.split('\n');
  const owners: (Track | null)[] = [];
  let owner: Track | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('/*')) {
      const heading = (lines[i].replace(/^\/\*+\s*/, '') || (lines[i + 1] ?? '')).replace(
        /^\s*\*?\s*/,
        '',
      );
      const hit = STYLE_SECTIONS.find(([prefix]) => heading.startsWith(prefix));
      if (hit) owner = hit[1];
    }
    owners.push(owner);
  }
  return owners;
}

// What the event page sends the HUD after a save (WP-2.14), and the HUD's requests back. Shared by
// the event page (background/menu_saves.ts) and the HUD content script (hud.ts).

export interface HudCollection {
  id: string;
  name: string;
}

export interface HudTag {
  tag: string;
  rule: boolean;
}

export type FieldType = 'money' | 'time' | 'int' | 'text';

/** One listing value: the effective value (user correction, else the value read from the page). */
export interface ListingField {
  /** `user_overrides` key (auctions) or `product_details` column (products). */
  key: string;
  type: FieldType;
  value: string | number | null;
  currency?: string | null;
  /** The page time had no zone; the parser assumed one. */
  tzAssumed?: boolean;
  /** The value is a user correction. */
  edited?: boolean;
}

export type ListingProblem = 'challenge' | 'blocked' | 'no_access' | 'failed';

export interface ListingView {
  fields: ListingField[];
  /** Why no values were read from the page; null when the page was read. */
  problem: ListingProblem | null;
}

export interface SavedInfo {
  type: string;
  collection: HudCollection | null;
  tags: HudTag[];
  /** The item note (`body_md`); null for a text item, whose body is its content. */
  note: string | null;
  canNote: boolean;
  /** An extra line (catalog key). */
  detailKey?: string | null;
  /** "Choose…": open the collection picker at once. */
  openPicker?: boolean;
  listing?: ListingView | null;
}

export interface CollectionChoices {
  remembered: HudCollection | null;
  recent: HudCollection[];
  all: HudCollection[];
}

export type HudRequest =
  | { cmd: 'hudNote'; itemId: string; body: string }
  | { cmd: 'hudTag'; itemId: string; tag: string; remove?: boolean }
  | { cmd: 'hudMove'; itemId: string; collectionId: string | null; remember: boolean }
  | { cmd: 'hudCollections' }
  | { cmd: 'hudCorrect'; itemId: string; key: string; value: string | number };

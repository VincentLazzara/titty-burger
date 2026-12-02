// Card faces (07 §4.5, R-18, R-47; WP-10.22): which face an item shows. Home and the library views
// show one face per kind (HOME_FACES); a collection page may pick another from the kind's list
// (FACES), and an unset or unknown choice falls back to the Home face. The vocabulary is C9's
// (`core/page/faces.ts`, WP-10.27); this adds how a card resolves it.
import type { Row } from '@saver/extension/sync/merge';
import {
  CAPTION_STYLES,
  FACES,
  faceKind as kindOf,
  HOME_FACES,
  type CaptionStyle,
  type FaceId,
  type FaceKind,
} from '@/core/page/faces';
import { storedVideo } from '@/core/video';

export { CAPTION_STYLES, FACES, HOME_FACES };
export type { CaptionStyle, FaceId, FaceKind };

/** How a card meets its box: its own height, a square grid cell, or a justified row's box. */
export type Fit = 'natural' | 'cell' | 'fill';

/**
 * The kind of face an item wears. With its assets, a stored video (WP-10.60) is a picture: its
 * poster, as an image's; without them it is what its type says.
 */
export const faceKind = (item: Row, assets?: readonly Row[]): FaceKind =>
  assets && storedVideo(item, assets) ? 'image' : kindOf(item as { type?: unknown; url?: unknown });

/** The face an item wears: the asked one when its kind has it, else its Home face. */
export function resolveFace(
  item: Row,
  face?: FaceId | string | null,
  assets?: readonly Row[],
): FaceId {
  const kind = faceKind(item, assets);
  return face && (FACES[kind] as readonly string[]).includes(face)
    ? (face as FaceId)
    : HOME_FACES[kind];
}

/** The caption a picture face takes when none is asked for. */
export function defaultCaption(face: FaceId): CaptionStyle {
  return face === 'glass' ? 'glass' : face === 'placard' ? 'placard' : 'plain';
}

export const isCaptionStyle = (v: unknown): v is CaptionStyle =>
  (CAPTION_STYLES as readonly unknown[]).includes(v);

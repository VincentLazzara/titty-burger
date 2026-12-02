// The look of a collection's cards and surface (WP-10.27, R-46, R-47; 07 §4.9; F10, F14): its
// texture (none, grain, paper, film), the face each kind of item wears (a row per kind with small
// face thumbnails, "Library default" first), the caption style, and the spacing. Each pick is one
// style write of one key (a map write); every choice is a radio with arrow keys, pressed in, with
// a Tip for its name where it shows no words.
import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  CAPTION_STYLES,
  FACES,
  FACE_KINDS,
  HOME_FACES,
  SPACINGS,
  SPACING_IDS,
  type CaptionStyle,
  type CardFaces,
  type FaceId,
  type FaceKind,
  type Spacing,
} from '@/core/page/faces';
import { TEXTURES, textureLayers, type Texture } from '@/core/page/style';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { Tip } from '@/ui/kit/popover';
import { useScheme } from '@/ui/look/scheme';
import { gridKeys } from './gridNav';

/** Arrow keys move along a row of radios and pick, as a native radio group does. */
function radioKeys(e: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const at = radios.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
  const next =
    e.key === 'Home'
      ? radios[0]
      : e.key === 'End'
        ? radios.at(-1)
        : radios[(at + step + radios.length) % radios.length];
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.click();
}

// -- texture ------------------------------------------------------------------------------------

/** A pattern on a 40 px tile, in the panel's own ink. */
function TextureArt({ texture }: { texture: Texture }) {
  const layers = textureLayers(texture, useScheme() === 'dark');
  return (
    <span className="look-texture-art" aria-hidden>
      {layers && (
        <>
          <i style={layers.base as CSSProperties} />
          {layers.overlay && <i style={layers.overlay as CSSProperties} />}
        </>
      )}
    </span>
  );
}

export function TexturePicker({
  value,
  onChange,
}: {
  value: Texture;
  onChange(texture: Texture): void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={t('customize.texture')}
      className="grid grid-cols-4 gap-1.5"
      onKeyDown={gridKeys}
    >
      {TEXTURES.map((x) => {
        const on = value === x;
        return (
          <button
            key={x}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            data-texture-choice={x}
            className="style-choice pressable"
            onClick={() => !on && onChange(x)}
          >
            <TextureArt texture={x} />
            <span className="style-choice-label">{t(`customize.texture.${x}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

// -- faces --------------------------------------------------------------------------------------

/**
 * A face in miniature (34 × 42): drawn from CSS alone, so it reads at a glance before the faces
 * themselves (ui/faces) are on the page: a picture, a matte, a placard's lines, a note's rules.
 */
export function FaceThumb({ face, className }: { face: FaceId; className?: string }) {
  return (
    <span className={cn('face-thumb', className)} data-face={face} aria-hidden>
      <i className="face-thumb-a" />
      <i className="face-thumb-b" />
      <i className="face-thumb-c" />
    </span>
  );
}

const faceName = (face: FaceId) => t(`customize.face.${face}`);

function FaceRow({
  kind,
  value,
  onChange,
}: {
  kind: FaceKind;
  value: FaceId | undefined;
  onChange(face: FaceId | null): void;
}) {
  const home = HOME_FACES[kind];
  // "Library default" stands for the Home face, so the list leaves that face out.
  const choices: (FaceId | null)[] = [null, ...FACES[kind].filter((f) => f !== home)];
  const current = value && value !== home ? value : null;
  const kindName = t(`customize.kind.${kind}`);
  return (
    <div className="face-row" data-face-kind={kind}>
      <div className="face-row-head">
        <span className="face-row-kind">{kindName}</span>
        <span className="face-row-current">
          {current ? faceName(current) : t('customize.libraryDefault')}
        </span>
      </div>
      <div
        role="radiogroup"
        aria-label={kindName}
        className="face-row-choices"
        onKeyDown={radioKeys}
      >
        {choices.map((face) => {
          const on = current === face;
          const label = face ? faceName(face) : t('customize.libraryDefault');
          return (
            <Tip key={face ?? 'library'} label={label} side="top">
              <button
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={t('customize.faceChoice', { kind: kindName, face: label })}
                tabIndex={on ? 0 : -1}
                data-face={face ?? 'library'}
                className="face-choice pressable"
                onClick={() => !on && onChange(face)}
              >
                <FaceThumb face={face ?? home} />
                {!face && <span className="face-choice-home" aria-hidden />}
              </button>
            </Tip>
          );
        })}
      </div>
    </div>
  );
}

/** A face per kind of item. A write carries the whole `card_faces` map, or null when it empties. */
export function FacePicker({
  value,
  onChange,
}: {
  value: CardFaces;
  onChange(faces: CardFaces | null): void;
}) {
  // Picks quicker than the page rebuilds build on each other and show at once, not as the page
  // was last drawn; a change from elsewhere (undo, another browser) shows when it lands.
  const [shown, setShown] = useState(value);
  const latest = useRef(value);
  const key = JSON.stringify(value);
  const seen = useRef(key);
  if (seen.current !== key) {
    seen.current = key;
    latest.current = value;
    if (shown !== value) setShown(value);
  }
  const set = (kind: FaceKind, face: FaceId | null) => {
    const next: CardFaces = { ...latest.current };
    if (face && face !== HOME_FACES[kind]) next[kind] = face;
    else delete next[kind];
    latest.current = next;
    setShown(next);
    onChange(Object.keys(next).length ? next : null);
  };
  return (
    <div className="face-rows">
      {FACE_KINDS.map((kind) => (
        <FaceRow key={kind} kind={kind} value={shown[kind]} onChange={(f) => set(kind, f)} />
      ))}
    </div>
  );
}

// -- captions -----------------------------------------------------------------------------------

const CAPTION_CHOICES: readonly (CaptionStyle | 'auto')[] = ['auto', ...CAPTION_STYLES];

export function CaptionPicker({
  value,
  onChange,
}: {
  value: CaptionStyle | null;
  onChange(caption: CaptionStyle | null): void;
}) {
  const current = value ?? 'auto';
  return (
    <div
      role="radiogroup"
      aria-label={t('customize.captions')}
      className="look-caption-choices grid grid-cols-5 gap-1.5"
      onKeyDown={gridKeys}
    >
      {CAPTION_CHOICES.map((c) => {
        const on = current === c;
        const label = c === 'auto' ? t('customize.captionDefault') : t(`customize.caption.${c}`);
        const radio = (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={c === 'auto' ? label : undefined}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            data-caption-choice={c}
            className="style-choice pressable"
            onClick={() => !on && onChange(c === 'auto' ? null : c)}
          >
            <span className="caption-art" data-caption={c} aria-hidden>
              <i />
            </span>
            <span className="style-choice-label">
              {c === 'auto' ? t('customize.captionAuto') : label}
            </span>
          </button>
        );
        return c === 'auto' ? (
          <Tip key={c} label={label} side="top">
            {radio}
          </Tip>
        ) : (
          radio
        );
      })}
    </div>
  );
}

// -- spacing ------------------------------------------------------------------------------------

export function SpacingPicker({
  value,
  onChange,
}: {
  value: Spacing;
  onChange(spacing: Spacing): void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={t('customize.spacing')}
      className="grid grid-cols-3 gap-1.5"
      onKeyDown={gridKeys}
    >
      {SPACING_IDS.map((s) => {
        const on = value === s;
        return (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-grid-cell=""
            data-spacing-choice={s}
            className="style-choice pressable"
            onClick={() => !on && onChange(s)}
          >
            <span
              className="spacing-art"
              style={{ '--gap': `${SPACINGS[s] / 6}px` } as CSSProperties}
              aria-hidden
            >
              <i />
              <i />
              <i />
            </span>
            <span className="style-choice-label">{t(`customize.spacing.${s}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

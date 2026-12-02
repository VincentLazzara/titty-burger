// The placard (07 §4.5, R-18, R-22): ideas, quotes, files and pages without a picture, and the
// caption under a page's picture. An inventory line in tracked mono ("SITE · SAVED 2026.11.03"),
// the title in Newsreader italic, a hairline rule, then the description; the note, when there is
// one, in its own style under them (never the description's, LIB-15). Its back (the hover bar's
// ⓘ or I) says the note, the source and the saved date. After opensourceui.in's
// museum-placard-card (MIT, © 2026 Bidyut Kundu), on Saver tokens.
import type { Row } from '@saver/extension/sync/merge';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { excerpt, formatDate, host, siteName } from '@/ui/library/format';
import { faceKind } from './ids';
import {
  BACK,
  backFacts,
  PLACARD,
  PLACARD_CAPTION,
  savedMs,
  typeLabel,
  type FaceLayout,
} from './layout';
import { NoteSnippet } from './NoteSnippet';
import { noteOf } from './text';

const clamp = (lines: number, line: number): CSSProperties => ({
  height: lines * line,
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: lines,
  overflow: 'hidden',
});

/** A placard of words: the whole card. */
export function PlacardFace({ item, layout }: { item: Row; layout: FaceLayout }) {
  const P = PLACARD;
  return (
    <div
      data-face-body="placard"
      data-panel={faceKind(item) === 'link' ? 'text' : undefined}
      className="face-placard flex size-full flex-col text-left"
      style={{
        padding: `${P.top}px ${P.padX}px 0`,
        ...(layout.cut
          ? {
              maskImage:
                'linear-gradient(to bottom, #000 calc(100% - 52px), transparent calc(100% - 30px))',
            }
          : undefined),
      }}
    >
      <div className="face-inventory shrink-0 truncate" style={{ height: P.inventory }}>
        {layout.inventory}
      </div>
      <div
        className="face-placard-title shrink-0 font-display text-[16px] leading-[22px] break-words italic"
        style={{ marginTop: P.titleGap, ...clamp(layout.titleLines, P.title) }}
      >
        {layout.title}
      </div>
      {layout.meta && (
        <div
          className="face-placard-muted shrink-0 truncate text-[12px] leading-4"
          style={{ marginTop: P.metaGap, height: P.meta }}
        >
          {layout.meta}
        </div>
      )}
      <div aria-hidden className="face-rule shrink-0" style={{ marginTop: P.ruleGap, height: 1 }} />
      {layout.descLines > 0 && (
        <p
          data-description=""
          className="face-placard-muted shrink-0 text-[11.5px] leading-4 break-words"
          style={{ marginTop: P.ruleGap, ...clamp(layout.descLines, P.desc) }}
        >
          {layout.desc}
        </p>
      )}
      {layout.snippet && (
        <NoteSnippet
          snippet={layout.snippet}
          className="shrink-0"
          style={{ marginTop: P.noteGap }}
        />
      )}
    </div>
  );
}

/** A placard under a page's picture: its words, then the note on a line of its own. */
export function PlacardCaption({ layout }: { layout: FaceLayout }) {
  const C = PLACARD_CAPTION;
  return (
    <div
      data-caption="placard"
      className="face-placard shrink-0 text-left"
      style={{ height: layout.foot, padding: `${C.pad}px ${C.padX}px 0` }}
    >
      <div className="face-inventory truncate" style={{ height: C.inventory }}>
        {layout.inventory}
      </div>
      {layout.titleLines > 0 && (
        <div
          className="face-placard-title font-display text-[16px] leading-[21px] break-words italic"
          style={{ marginTop: C.titleGap, ...clamp(layout.titleLines, C.title) }}
        >
          {layout.title}
        </div>
      )}
      {layout.descLines > 0 && (
        <>
          <div aria-hidden className="face-rule" style={{ marginTop: C.ruleGap, height: 1 }} />
          <p
            data-description=""
            className="face-placard-muted text-[11.5px] leading-4 break-words"
            style={{ marginTop: C.ruleGap, ...clamp(layout.descLines, C.desc) }}
          >
            {layout.desc}
          </p>
        </>
      )}
      {layout.snippet && <NoteSnippet snippet={layout.snippet} style={{ marginTop: C.noteGap }} />}
    </div>
  );
}

function BackRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="face-inventory" style={{ height: BACK.label - 4 }}>
        {label}
      </div>
      <div className="mt-1 min-w-0">{children}</div>
    </div>
  );
}

/**
 * The placard's back (R-22): the note, the source, the saved date and the type, as many as fit
 * over the room it keeps at its foot for the hover bar, which docks there while the back shows
 * (V1b, round 3: the bar rode at the front's place, over a fact, and the saved date over the first
 * line). Facts that do not fit go, the type first; never half a fact.
 */
export function PlacardBack({ item, height }: { item: Row; height: number }) {
  const note = noteOf(item);
  const kind = faceKind(item);
  // An idea's text is its face: its back says where it came from and when.
  const said = kind === 'text' ? null : note;
  const source = siteName(item) ?? host(item);
  const facts = backFacts(height, kind !== 'text', Boolean(source));
  return (
    <div
      data-face-back=""
      className="face-placard-back flex size-full flex-col overflow-hidden text-left"
      style={{ padding: `${BACK.pad}px ${BACK.pad}px 0` }}
    >
      <div
        data-back-facts=""
        className="flex min-h-0 flex-col overflow-hidden"
        style={{ gap: BACK.gap, height: facts.height }}
      >
        {facts.note > 0 && (
          <BackRow label={t('face.back.note')}>
            {said ? (
              <p
                className="font-display text-[13.5px] leading-[18px] italic"
                style={clamp(facts.note, BACK.line)}
              >
                {excerpt(said, 400)}
              </p>
            ) : (
              <p className="face-placard-muted text-[12px] leading-[18px]">
                {t('face.back.noNote')}
              </p>
            )}
          </BackRow>
        )}
        {facts.source && (
          <BackRow label={t('face.back.source')}>
            <p className="truncate text-[12.5px] leading-[18px]">{source}</p>
          </BackRow>
        )}
        {facts.saved && (
          <BackRow label={t('face.back.saved')}>
            <p className="text-[12.5px] leading-[18px]">{formatDate(savedMs(item))}</p>
          </BackRow>
        )}
        {facts.type && (
          <BackRow label={t('face.back.type')}>
            <p className={cn('text-[12.5px] leading-[18px]')}>{typeLabel(item.type)}</p>
          </BackRow>
        )}
      </div>
    </div>
  );
}

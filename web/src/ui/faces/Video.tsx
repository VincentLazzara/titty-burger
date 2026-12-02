// A stored video's card (WP-10.60): its poster (the item's cover: its thumbnail, or a screenshot
// of the player) with the play mark and its running time, and, YouTube-style, the video itself
// playing muted over the poster after 250 ms of hover. Only under a fine pointer, never with
// reduced motion, and only once the video is uploaded (before that the card is its poster); one
// card plays at a time, app-wide; it fades in once it plays, a thin line along the foot shows how
// far it is, and it is gone the moment the pointer leaves. It lives inside the face, so a library
// card and a page's tile both get it. A linked video (YouTube, Vimeo, a stream) keeps its poster
// and never plays here: its card has nothing to play.
import type { Row } from '@saver/extension/sync/merge';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { videoSeconds } from '@/core/video';
import { useVideoSource } from '@/ui/library/video_source';
import { finePointer, reducedMotion } from './SavedDate';
import { clock } from './site_layout';

export const HOVER_VIDEO = { delayMs: 250 } as const;

/** The one hover preview playing now, app-wide: starting another stops it. */
let playing: (() => void) | null = null;

function claim(stop: () => void) {
  if (playing && playing !== stop) playing();
  playing = stop;
}

function release(stop: () => void) {
  if (playing === stop) playing = null;
}

/** The running time over a video's poster ("4:05"); it steps aside on hover (the select circle). */
export function DurationChip({ item }: { item: Row }) {
  const seconds = videoSeconds(item);
  if (seconds === null) return null;
  return (
    <span
      data-video-duration=""
      className="pointer-events-none absolute top-2 right-2 z-[1] rounded-[5px] bg-black/70 px-1.5 py-[1px] text-[11px] font-semibold text-white tabular-nums transition-opacity duration-(--dur-fast) group-hover:opacity-0"
    >
      {clock(seconds)}
    </span>
  );
}

/**
 * The hover preview of a stored video. It listens on its card (the nearest `[data-item]`), so
 * the whole card is the hover target, its caption included.
 */
export function HoverVideo({ video }: { video: Row }) {
  // Only an uploaded video previews: a card never reads a whole local copy for a hover.
  return video.state === 'uploaded' ? <HoverLayer video={video} /> : null;
}

function HoverLayer({ video }: { video: Row }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    const host = (el?.closest('[data-item]') as HTMLElement | null) ?? el?.parentElement ?? null;
    if (!host) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
      setOn(false);
      release(stop);
    };
    const enter = (e: Event) => {
      const type = (e as PointerEvent).pointerType;
      if (type && type !== 'mouse') return;
      // A pointer that comes in with its button held carries a drag (a page card passing over;
      // the drag layer lets the pointer through since round 2): no preview under it.
      if ((e as PointerEvent).buttons) return;
      if (!finePointer() || reducedMotion()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        claim(stop);
        setOn(true);
      }, HOVER_VIDEO.delayMs);
    };
    host.addEventListener('pointerenter', enter);
    host.addEventListener('pointerleave', stop);
    // A press opens or selects the card: the preview gives way to whatever comes next.
    host.addEventListener('pointerdown', stop);
    return () => {
      host.removeEventListener('pointerenter', enter);
      host.removeEventListener('pointerleave', stop);
      host.removeEventListener('pointerdown', stop);
      stop();
    };
  }, []);
  return (
    <span ref={ref} aria-hidden className="pointer-events-none absolute inset-0">
      {on && <Preview video={video} />}
    </span>
  );
}

function Preview({ video }: { video: Row }) {
  const { src, retry } = useVideoSource(video);
  const [shown, setShown] = useState(false);
  const [progress, setProgress] = useState(0);
  if (!src) return null;
  return (
    <>
      <video
        src={src}
        muted
        loop
        playsInline
        autoPlay
        preload="metadata"
        tabIndex={-1}
        data-hover-video=""
        data-playing={shown ? '' : undefined}
        onPlaying={() => setShown(true)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration > 0 && Number.isFinite(v.duration))
            setProgress(v.currentTime / v.duration);
        }}
        onError={() => {
          setShown(false);
          retry();
        }}
        className={cn(
          'absolute inset-0 size-full object-cover transition-opacity duration-(--dur)',
          shown ? 'opacity-100' : 'opacity-0',
        )}
      />
      {shown && (
        <span data-hover-progress="" className="absolute inset-x-0 bottom-0 h-[2px] bg-white/25">
          <span
            className="block h-full bg-white/90"
            style={{ width: `${Math.round(progress * 1000) / 10}%` }}
          />
        </span>
      )}
    </>
  );
}

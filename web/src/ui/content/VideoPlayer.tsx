// A video in the overlay (WP-10.60). A stored video plays here in the browser's own player,
// streamed from a Storage signed URL (Range requests; never through the display cache), or from
// this browser's copy of the bytes before its upload; a media error signs the URL again (they last
// an hour) and the player picks up where it was. A linked YouTube or Vimeo video plays in its
// site's embed, built from the id in its address (youtube-nocookie.com, player.vimeo.com); any
// other linked video shows its poster and "Open on <site>". The text version, when there is one,
// sits under the player, and its times seek the player (a YouTube or Vimeo embed reloads at that
// time).
import type { Row } from '@saver/extension/sync/merge';
import { ExternalLink, LoaderCircle } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { embedSrc, linkedEmbed, type Embed } from '@/core/video';
import { displayTitle } from '@/core/text';
import { t } from '@/messages/t';
import { Button } from '@/ui/kit/button';
import { host, siteName } from '@/ui/library/format';
import { AssetImage, cardAsset, fullAsset, useAssetUrl } from '@/ui/library/media';
import { useVideoSource } from '@/ui/library/video_source';
import { TranscriptView } from './TranscriptView';

/** The iframe's permissions and referrer (YouTube refuses an embed sent with no Referer). */
export const EMBED_ALLOW = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
export const EMBED_REFERRER = 'strict-origin-when-cross-origin';

const titleOf = (item: Row) => displayTitle(item) || t('type.video');

/** The text version under a player, when it is ready; else its state in a quiet line. */
function Transcript({
  item,
  transcript,
  assets,
  onSeek,
}: {
  item: Row;
  transcript: Row | undefined;
  assets: Row[];
  onSeek?: (seconds: number) => void;
}) {
  const state = (transcript?.state as string | undefined) ?? null;
  const file = assets.find(
    (a) => a.id === transcript?.segments_asset_id && a.state === 'uploaded' && a.deleted_at == null,
  );
  if (state === 'available' && file)
    return (
      <div className="min-h-0 flex-1 border-t border-line" data-video-transcript="">
        <TranscriptView item={item} asset={file} onSeek={onSeek} />
      </div>
    );
  if (!state || state === 'available') return null;
  return (
    <p className="shrink-0 px-6 pb-5 text-center text-[13px] text-muted">
      {t(`transcript.${state}`)}
    </p>
  );
}

/** The player over its text version: the player takes the room the text leaves it. */
function Stage({ player, below }: { player: ReactNode; below: ReactNode }) {
  return (
    <div className="flex size-full flex-col" data-pane="video">
      <div
        className={
          below
            ? 'grid max-h-[62%] min-h-[200px] shrink-0 place-items-center bg-black/90 p-3 md:p-5'
            : 'grid min-h-0 flex-1 place-items-center bg-black/90 p-4 md:p-8'
        }
      >
        {player}
      </div>
      {below}
    </div>
  );
}

function Message({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="max-w-[44ch] px-6 text-center text-white/80">
      <p className="text-[14px]">{text}</p>
      {children}
    </div>
  );
}

/** A stored video: the browser's player over its poster, keyed by the item (it stops on a move). */
export function StoredVideoPane({
  item,
  video,
  transcript,
  assets,
  download,
}: {
  item: Row;
  video: Row;
  transcript: Row | undefined;
  assets: Row[];
  /** The Download button, offered when the video cannot play here. */
  download?: ReactNode;
}) {
  const { src, failed, retry } = useVideoSource(video, video.state !== 'failed');
  const poster = useAssetUrl(cardAsset(item, assets)).url;
  const ref = useRef<HTMLVideoElement>(null);
  const at = useRef(0);
  const seek = useCallback((seconds: number) => {
    const v = ref.current;
    if (!v) return;
    v.currentTime = seconds;
    void v.play()?.catch(() => undefined);
  }, []);
  let player: ReactNode;
  if (video.state === 'failed') {
    // Its upload was refused (too large for the storage, say): it is not in the library.
    player = <Message text={t('video.uploadFailed')} />;
  } else if (failed) {
    player = (
      <Message text={video.state === 'uploaded' ? t('video.cannotPlay') : t('media.arriving')}>
        {video.state === 'uploaded' && download ? <div className="mt-4">{download}</div> : null}
      </Message>
    );
  } else {
    player = (
      <>
        <video
          key={item.id}
          ref={ref}
          src={src ?? undefined}
          poster={poster ?? undefined}
          controls
          autoPlay
          playsInline
          preload="metadata"
          aria-label={titleOf(item)}
          data-video-player="stored"
          className="max-h-full max-w-full rounded-lg bg-black outline-none"
          onTimeUpdate={(e) => {
            if (e.currentTarget.currentTime > 0) at.current = e.currentTarget.currentTime;
          }}
          onLoadedMetadata={(e) => {
            // A new address for the same video (signed again, or uploaded meanwhile): pick up.
            const v = e.currentTarget;
            if (at.current > 0 && v.currentTime < 0.5) v.currentTime = at.current;
          }}
          onError={(e) => {
            const v = e.currentTarget;
            if (!v.getAttribute('src')) return;
            if (v.currentTime > 0) at.current = v.currentTime;
            retry();
          }}
        />
        {!src && (
          <LoaderCircle
            className="absolute size-5 animate-spin text-white/70"
            aria-label={t('media.loading')}
          />
        )}
      </>
    );
  }
  return (
    <Stage
      player={<div className="relative grid size-full place-items-center">{player}</div>}
      below={<Transcript item={item} transcript={transcript} assets={assets} onSeek={seek} />}
    />
  );
}

/** A linked video: its site's player for YouTube and Vimeo, else its poster and its site. */
export function LinkedVideoPane({
  item,
  transcript,
  assets,
}: {
  item: Row;
  transcript: Row | undefined;
  assets: Row[];
}) {
  const embed = linkedEmbed(item.source_url);
  const [start, setStart] = useState<{ at: number; n: number } | null>(null);
  const seek = useCallback(
    (seconds: number) => setStart((s) => ({ at: seconds, n: (s?.n ?? 0) + 1 })),
    [],
  );
  const below = (
    <Transcript
      item={item}
      transcript={transcript}
      assets={assets}
      onSeek={embed ? seek : undefined}
    />
  );
  if (embed) {
    return (
      <Stage
        player={
          <EmbedFrame
            key={`${item.id}:${start?.n ?? 0}`}
            item={item}
            embed={embed}
            start={start?.at}
          />
        }
        below={below}
      />
    );
  }
  const poster = fullAsset(item, assets);
  const site = siteName(item) ?? host(item);
  const href =
    typeof item.source_url === 'string' && /^https?:/i.test(item.source_url)
      ? item.source_url
      : null;
  return (
    <Stage
      player={
        <div
          className="flex size-full flex-col items-center justify-center gap-4"
          data-video-linked=""
        >
          {poster && (
            <AssetImage
              asset={poster}
              fit="contain"
              tint="transparent"
              alt=""
              className="aspect-video w-full max-w-[860px] rounded-lg"
            />
          )}
          {href && (
            <Button asChild className="rounded-full">
              <a href={href} target="_blank" rel="noreferrer noopener" data-video-open="">
                <ExternalLink />
                {site ? t('video.openOn', { site }) : t('media.openVideo')}
              </a>
            </Button>
          )}
        </div>
      }
      below={below}
    />
  );
}

/** YouTube's or Vimeo's player for the id in the item's address, never the address itself. */
function EmbedFrame({ item, embed, start }: { item: Row; embed: Embed; start?: number }) {
  return (
    <iframe
      title={titleOf(item)}
      src={embedSrc(embed, { start, autoplay: true })}
      allow={EMBED_ALLOW}
      allowFullScreen
      referrerPolicy={EMBED_REFERRER}
      data-video-embed={embed.provider}
      className="aspect-video max-h-full w-full max-w-[1100px] rounded-lg border-0 bg-black"
    />
  );
}

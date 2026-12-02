// A video's text version (READ-03, ADR-0008): paragraphs of segments with links to that moment in
// the source, and search inside the text. Under a player in the overlay (WP-10.60) the times seek
// that player instead (`onSeek`).
import type { Row } from '@saver/extension/sync/merge';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/ui/app/context';
import { t } from '@/messages/t';
import { Input } from '@/ui/kit/controls';

interface Segment {
  start: number;
  end: number;
  text: string;
}

function clock(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

function at(url: string, seconds: number): string {
  try {
    const u = new URL(url);
    u.searchParams.set('t', `${Math.floor(seconds)}s`);
    return u.toString();
  } catch {
    return url;
  }
}

/** Segments in paragraphs of about a minute, breaking at a pause. */
function paragraphs(segments: Segment[]): Segment[][] {
  const out: Segment[][] = [];
  let current: Segment[] = [];
  for (const s of segments) {
    const last = current[current.length - 1];
    if (current.length && (s.start - current[0].start > 60 || (last && s.start - last.end > 2.5))) {
      out.push(current);
      current = [];
    }
    current.push(s);
  }
  if (current.length) out.push(current);
  return out;
}

export function TranscriptView({
  item,
  asset,
  onSeek,
}: {
  item: Row;
  asset: Row;
  /** Plays the video from a time, in seconds; without it the times open the source there. */
  onSeek?: (seconds: number) => void;
}) {
  const { cache } = useApp();
  const [segments, setSegments] = useState<Segment[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  useEffect(() => {
    let alive = true;
    cache
      .text({
        sha256: asset.sha256 as string,
        bucket: asset.bucket as string,
        storage_path: asset.storage_path as string,
        mime: 'application/json',
      })
      .then((text) => {
        const doc = JSON.parse(text) as { segments?: Segment[] };
        if (alive) setSegments(Array.isArray(doc.segments) ? doc.segments : []);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [cache, asset]);
  const groups = useMemo(() => paragraphs(segments ?? []), [segments]);
  const q = query.trim().toLowerCase();
  const matches = q ? (segments ?? []).filter((s) => s.text.toLowerCase().includes(q)).length : 0;
  if (failed) return <p className="p-8 text-[14px] text-muted">{t('transcript.failedHere')}</p>;
  if (!segments) return <p className="p-8 text-[14px] text-muted">{t('media.loading')}</p>;
  const source = item.source_url ? String(item.source_url) : null;
  return (
    <div className="flex size-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-6 py-3">
        <Search className="size-4 text-muted" aria-hidden />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('transcript.search')}
          aria-label={t('transcript.search')}
          className="max-w-[320px]"
        />
        {q && (
          <span className="text-[12px] text-muted">
            {t('transcript.matches', { count: matches })}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-[68ch] space-y-5 text-[16px] leading-[1.65]">
          {groups.map((g) => (
            <p key={g[0].start}>
              {onSeek ? (
                <button
                  type="button"
                  onClick={() => onSeek(g[0].start)}
                  aria-label={t('video.playFrom', { time: clock(g[0].start) })}
                  data-seek={g[0].start}
                  className="mr-2 cursor-pointer font-mono text-[12px] text-accent hover:underline"
                >
                  {clock(g[0].start)}
                </button>
              ) : source ? (
                <a
                  href={at(source, g[0].start)}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="mr-2 font-mono text-[12px] text-accent"
                >
                  {clock(g[0].start)}
                </a>
              ) : (
                <span className="mr-2 font-mono text-[12px] text-muted">{clock(g[0].start)}</span>
              )}
              {g.map((s) =>
                q && s.text.toLowerCase().includes(q) ? (
                  <mark key={s.start} className="rounded bg-mark/45 px-0.5 text-inherit">
                    {s.text}{' '}
                  </mark>
                ) : (
                  <span key={s.start}>{s.text} </span>
                ),
              )}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

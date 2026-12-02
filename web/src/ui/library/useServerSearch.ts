// Text also asks the server when online (WP-10.4): article and transcript text are not in this
// browser. Hits belong to the search that asked for them.
import { useEffect, useState } from 'react';
import type { Resolved } from '@/core/chips';
import { serverSearch, type Coverage, type ServerSearch } from '@/core/search';

export interface ServerSearchInput {
  resolved: Resolved | null;
  online: boolean;
  rpc: Parameters<typeof serverSearch>[0];
  trash: boolean;
  known: (id: string) => boolean;
}

export function useServerSearch({ resolved, online, rpc, trash, known }: ServerSearchInput): {
  server: ServerSearch | null;
  coverage: Coverage | null;
} {
  const [answer, setAnswer] = useState<{
    for: Resolved;
    server: ServerSearch | null;
    coverage: Coverage;
  } | null>(null);
  const text = resolved?.criteria.text.trim();
  const asks = Boolean(resolved && text && !resolved.impossible && online);
  useEffect(() => {
    if (!asks || !resolved) return;
    let alive = true;
    const timer = setTimeout(() => {
      serverSearch(rpc, resolved, trash, known).then(
        (server) => alive && setAnswer({ for: resolved, server, coverage: 'browser_and_server' }),
        () => alive && setAnswer({ for: resolved, server: null, coverage: 'server_unavailable' }),
      );
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [asks, resolved, rpc, trash, known]);

  if (!resolved) return { server: null, coverage: null };
  if (!text || resolved.impossible) return { server: null, coverage: 'browser' };
  if (!online) return { server: null, coverage: 'offline' };
  // Until this search's own answer comes, only this browser's matches show.
  if (answer?.for !== resolved) return { server: null, coverage: 'browser' };
  return { server: answer.server, coverage: answer.coverage };
}

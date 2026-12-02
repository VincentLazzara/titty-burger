// The budget of live canvases (WP-10.27, R-44): browsers keep only a few WebGL contexts, and a
// calm library needs at most two moving surfaces. A collection page's backdrop comes first, then
// the newest hovered Home card or gallery swatch; every other request draws a still frame.
import { resetStills } from './stills';
import { resetWebGLProbe } from './webgl';

export type LiveRole = 'page' | 'card' | 'swatch';
export const MAX_LIVE = 2;
const PRIORITY: Record<LiveRole, number> = { page: 2, card: 1, swatch: 1 };

interface Claim {
  role: LiveRole;
  at: number;
  granted: boolean;
  notify(granted: boolean): void;
}

const claims = new Set<Claim>();
let seq = 0;

function settle(): void {
  const order = [...claims].sort((a, b) => PRIORITY[b.role] - PRIORITY[a.role] || b.at - a.at);
  const changes: Claim[] = [];
  order.forEach((c, i) => {
    const granted = i < MAX_LIVE;
    if (granted !== c.granted) {
      c.granted = granted;
      changes.push(c);
    }
  });
  // Give canvases up before others take theirs.
  for (const c of changes.filter((x) => !x.granted)) c.notify(false);
  for (const c of changes.filter((x) => x.granted)) c.notify(true);
}

/** Asks for a live canvas; `notify` says when it is granted or taken back. Returns the release. */
export function claimLive(role: LiveRole, notify: (granted: boolean) => void): () => void {
  const claim: Claim = { role, at: ++seq, granted: false, notify };
  claims.add(claim);
  settle();
  return () => {
    if (!claims.delete(claim)) return;
    settle();
  };
}

/** How many canvases are live now. */
export function liveCount(): number {
  return [...claims].filter((c) => c.granted).length;
}

/** Tests: forget the probe, the claims and the still frames. */
export function resetLookRuntime(): void {
  resetWebGLProbe();
  claims.clear();
  seq = 0;
  resetStills();
}

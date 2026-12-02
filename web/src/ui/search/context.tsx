// The library's search state (WP-10.21, R-06, R-07): the chips and the typed text, driven by the
// sidebar's field and shown in the main area. A search started on Home or another library view
// searches everything; one started inside a collection (or the Trash) stays there behind a
// removable scope chip "in Lisbon trip ×". Leaving for another view clears the search.
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type { Scope } from '@/core/scope';

/** Where a search stays: the collection or the Trash it started in. */
export type Within = { kind: 'collection'; id: string } | { kind: 'trash' };

export interface SearchApi {
  chips: string[];
  typing: string;
  /** The scope chip, while it stays. */
  within: Within | null;
  /** Chips or typed text narrow the library. */
  active: boolean;
  setChips(chips: string[]): void;
  setTyping(text: string): void;
  /** Turns a term into a chip (Return or a suggestion). */
  addChip(text: string): void;
  /** Drops the scope chip: the search covers everything. */
  dropWithin(): void;
  clear(): void;
  /** The field registers here, so ⌘K, `/` and the phone's search button can focus it. */
  field: MutableRefObject<HTMLInputElement | null>;
  focus(): void;
  /** Escape with nothing left to clear: back to the route before the search. */
  exit(): void;
}

export const SearchContext = createContext<SearchApi | null>(null);

export function useSearch(): SearchApi {
  const api = useContext(SearchContext);
  if (!api) throw new Error('useSearch outside the library');
  return api;
}

/** The scope a search stays in when it starts on `scope`. */
export function withinOf(scope: Scope): Within | null {
  if (scope.kind === 'collection') return { kind: 'collection', id: scope.id };
  if (scope.kind === 'trash') return { kind: 'trash' };
  return null;
}

/** The scope a search covers: its scope chip's, else everything. */
export function searchScope(within: Within | null): Scope {
  if (!within) return { kind: 'all' };
  return within.kind === 'trash' ? { kind: 'trash' } : { kind: 'collection', id: within.id };
}

interface State {
  chips: string[];
  typing: string;
  within: Within | null;
}

const isActive = (s: Pick<State, 'chips' | 'typing'>) =>
  s.chips.length > 0 || s.typing.trim().length > 0;

/** The state after a change: a search that starts takes its scope chip from `origin`. */
export function changeSearch(
  s: State,
  patch: Partial<Pick<State, 'chips' | 'typing'>>,
  origin: Scope,
): State {
  const n = { ...s, ...patch };
  if (!isActive(n)) n.within = null;
  else if (!isActive(s)) n.within = withinOf(origin);
  return n;
}

/**
 * The search state of one library window. `origin` is the scope of the current route, read when a
 * search starts; `onExit` runs when Escape has nothing left to clear.
 */
export function useSearchState({
  origin,
  onExit,
  onFocus,
}: {
  origin: Scope;
  onExit(): void;
  /** Before the field takes the focus (⌘K unfolds a folded sidebar). */
  onFocus?(): void;
}): SearchApi {
  const [state, setState] = useState<State>({ chips: [], typing: '', within: null });
  const field = useRef<HTMLInputElement | null>(null);
  const originRef = useRef(origin);
  originRef.current = origin;
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const focusRef = useRef(onFocus);
  focusRef.current = onFocus;

  const change = useCallback(
    (patch: Partial<Pick<State, 'chips' | 'typing'>>) =>
      setState((s) => changeSearch(s, patch, originRef.current)),
    [],
  );
  const setChips = useCallback((chips: string[]) => change({ chips }), [change]);
  const setTyping = useCallback((typing: string) => change({ typing }), [change]);
  const addChip = useCallback((text: string) => {
    const clean = text.trim();
    setState((s) =>
      changeSearch(
        s,
        { typing: '', chips: !clean || s.chips.includes(clean) ? s.chips : [...s.chips, clean] },
        originRef.current,
      ),
    );
  }, []);
  const clear = useCallback(() => setState({ chips: [], typing: '', within: null }), []);
  const dropWithin = useCallback(() => setState((s) => ({ ...s, within: null })), []);
  const focus = useCallback(() => {
    focusRef.current?.();
    // A folded sidebar draws its field a frame later.
    let frames = 0;
    const go = () => {
      if (field.current) {
        field.current.focus();
        field.current.select();
      } else if ((frames += 1) < 10) requestAnimationFrame(go);
    };
    go();
  }, []);
  const exit = useCallback(() => exitRef.current(), []);

  return useMemo(
    () => ({
      ...state,
      active: isActive(state),
      setChips,
      setTyping,
      addChip,
      dropWithin,
      clear,
      field,
      focus,
      exit,
    }),
    [state, setChips, setTyping, addChip, dropWithin, clear, focus, exit],
  );
}

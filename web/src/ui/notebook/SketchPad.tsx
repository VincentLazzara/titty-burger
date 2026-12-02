// The sketch block's drawing pad (WP-10.25, R-33): perfect-freehand strokes on a sheet the width of
// the note's column and 320 px tall, resizable from 160 to 640 px by its bottom edge. Pen, marker
// and eraser; three inks (ink, accent, red); undo and redo; Cancel and Done. Done hands the strokes
// to the block, which saves the 2x PNG and the strokes JSON. Keys while the pad has the focus:
// P, M and E pick a tool, ⌘Z and ⇧⌘Z undo and redo, ⌘↵ is Done and Escape is Cancel.
import { Eraser, Highlighter, LoaderCircle, PenTool, Redo2, Undo2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import {
  addStroke,
  canRedo,
  canUndo,
  clampHeight,
  erase,
  fromData,
  MARKER_OPACITY,
  newSketch,
  redo,
  resize,
  SKETCH_HEIGHT,
  SKETCH_INKS,
  SKETCH_TOOLS,
  strokePath,
  undo,
  type Point,
  type SketchData,
  type SketchInk,
  type SketchState,
  type SketchTool,
  type Stroke,
} from '@/core/notes/sketch';
import { cn } from '@/lib/cn';
import { t } from '@/messages/t';
import { pressableScale } from '@/ui/kit/pressable';

/** The inks on screen: the theme's paper ink, its accent and a red that suits both themes. */
export const SCREEN_INKS: Record<SketchInk, string> = {
  ink: 'var(--paper-ink, #3d3a31)',
  accent: 'var(--accent, #ec5b2a)',
  red: 'var(--urge-now, #d23b3b)',
};

const TOOL_ICON = { pen: PenTool, marker: Highlighter, eraser: Eraser } as const;
const TOOL_KEY: Record<string, SketchTool> = { p: 'pen', m: 'marker', e: 'eraser' };
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** A width for a pad that is not laid out (tests). */
const FALLBACK_WIDTH = 640;

function Path({ stroke, done = true }: { stroke: Stroke; done?: boolean }) {
  const d = strokePath(stroke, done);
  if (!d) return null;
  return (
    <path
      d={d}
      fill={SCREEN_INKS[stroke.ink]}
      opacity={stroke.tool === 'marker' ? MARKER_OPACITY : 1}
      data-stroke={stroke.tool}
    />
  );
}

export function SketchPad({
  initial,
  onDone,
  onCancel,
}: {
  /** The strokes to edit; null for a new sketch. */
  initial: SketchData | null;
  onDone(data: SketchData): Promise<void> | void;
  onCancel(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<SVGSVGElement>(null);
  const [state, setState] = useState<SketchState | null>(() =>
    initial ? fromData(initial) : null,
  );
  const [tool, setTool] = useState<SketchTool>('pen');
  const [ink, setInk] = useState<SketchInk>('ink');
  const [live, setLive] = useState<Stroke | null>(null);
  const [rub, setRub] = useState<[number, number][] | null>(null);
  const [saving, setSaving] = useState(false);
  const drag = useRef<{ startY: number; height: number } | null>(null);

  // A new sketch takes the column's width when the pad is first laid out.
  useLayoutEffect(() => {
    if (state) return;
    const width = root.current?.getBoundingClientRect().width || FALLBACK_WIDTH;
    setState(newSketch(width));
  }, [state]);

  // The pad takes the focus, so its keys work at once.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  if (!state) return <div ref={root} className="nb-pad" data-nb-own="" />;
  const { width, height, strokes } = state.data;

  /** A pointer position in the sketch's own pixels. */
  const at = (e: PointerEvent): Point => {
    const box = surface.current!.getBoundingClientRect();
    const sx = box.width ? width / box.width : 1;
    const sy = box.height ? height / box.height : 1;
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return [(e.clientX - box.left) * sx, (e.clientY - box.top) * sy, pressure];
  };

  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || saving) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = at(e);
    if (tool === 'eraser') setRub([[p[0], p[1]]]);
    else setLive({ tool, ink, points: [p] });
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!live && !rub) return;
    const p = at(e);
    if (rub) setRub([...rub, [p[0], p[1]]]);
    else if (live) setLive({ ...live, points: [...live.points, p] });
  };
  const up = () => {
    if (live) setState((s) => (s ? addStroke(s, live) : s));
    if (rub) setState((s) => (s ? erase(s, rub) : s));
    setLive(null);
    setRub(null);
  };

  const shown = rub ? erase(state, rub).data.strokes : strokes;
  const done = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onDone(state.data);
    } finally {
      if (root.current) setSaving(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') {
      e.preventDefault();
      setState((s) => (s ? (e.shiftKey ? redo(s) : undo(s)) : s));
    } else if (mod && key === 'y' && !isMac) {
      e.preventDefault();
      setState((s) => (s ? redo(s) : s));
    } else if (mod && e.key === 'Enter') {
      e.preventDefault();
      void done();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (!mod && !e.altKey && TOOL_KEY[key] && e.target === root.current) {
      e.preventDefault();
      setTool(TOOL_KEY[key]);
    }
  };

  const resizeBy = (dy: number) => setState((s) => (s ? resize(s, s.data.height + dy) : s));
  const keys = (mac: string, other: string) => (isMac ? mac : other);

  return (
    <div
      ref={root}
      className="nb-pad"
      data-nb-own=""
      data-sketch-pad=""
      tabIndex={-1}
      role="group"
      aria-label={t('sketch.label')}
      onKeyDown={onKey}
    >
      <div className="nb-pad-bar" role="toolbar" aria-label={t('sketch.tools')}>
        <div className="nb-pad-group" role="radiogroup" aria-label={t('sketch.tool')}>
          {SKETCH_TOOLS.map((id) => {
            const Icon = TOOL_ICON[id];
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={tool === id}
                aria-label={`${t(`sketch.${id}`)} (${id[0].toUpperCase()})`}
                className={cn('nb-pad-tool', pressableScale)}
                onClick={() => setTool(id)}
              >
                <Icon aria-hidden className="size-4" strokeWidth={1.9} />
              </button>
            );
          })}
        </div>
        <span className="nb-pad-rule" aria-hidden />
        <div className="nb-pad-group" role="radiogroup" aria-label={t('sketch.inks')}>
          {SKETCH_INKS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={ink === id}
              aria-label={t(`sketch.ink.${id}`)}
              className={cn('nb-pad-ink', pressableScale)}
              disabled={tool === 'eraser'}
              onClick={() => setInk(id)}
            >
              <span style={{ background: SCREEN_INKS[id] }} aria-hidden />
            </button>
          ))}
        </div>
        <span className="nb-pad-rule" aria-hidden />
        <button
          type="button"
          className={cn('nb-pad-tool', pressableScale)}
          aria-label={`${t('sketch.undo')} (${keys('⌘Z', 'Ctrl+Z')})`}
          disabled={!canUndo(state)}
          onClick={() => setState(undo(state))}
        >
          <Undo2 aria-hidden className="size-4" strokeWidth={1.9} />
        </button>
        <button
          type="button"
          className={cn('nb-pad-tool', pressableScale)}
          aria-label={`${t('sketch.redo')} (${keys('⇧⌘Z', 'Ctrl+Y')})`}
          disabled={!canRedo(state)}
          onClick={() => setState(redo(state))}
        >
          <Redo2 aria-hidden className="size-4" strokeWidth={1.9} />
        </button>
        <span className="flex-1" />
        <button type="button" className={cn('nb-pad-text', pressableScale)} onClick={onCancel}>
          {t('sketch.cancel')}
        </button>
        <button
          type="button"
          className={cn('nb-pad-done', pressableScale)}
          onClick={() => void done()}
          aria-busy={saving || undefined}
          data-sketch-done=""
        >
          {saving && <LoaderCircle aria-hidden className="size-3.5 animate-spin" />}
          {t('sketch.done')}
        </button>
      </div>
      <svg
        ref={surface}
        className={cn('nb-pad-surface', tool === 'eraser' && 'is-erasing')}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMinYMin meet"
        style={{ aspectRatio: `${width} / ${height}` }}
        role="img"
        aria-label={t('sketch.canvas', { count: strokes.length })}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        data-strokes={strokes.length}
      >
        {shown.map((s, i) => (
          <Path key={i} stroke={s} />
        ))}
        {live && <Path stroke={live} done={false} />}
      </svg>
      <div
        className="nb-pad-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('sketch.resize')}
        aria-valuemin={SKETCH_HEIGHT.min}
        aria-valuemax={SKETCH_HEIGHT.max}
        aria-valuenow={height}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            resizeBy((e.key === 'ArrowUp' ? -1 : 1) * (e.shiftKey ? 80 : 20));
          }
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          drag.current = { startY: e.clientY, height };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !surface.current) return;
          const box = surface.current.getBoundingClientRect();
          const scale = box.width ? width / box.width : 1;
          const next = clampHeight(d.height + (e.clientY - d.startY) * scale);
          if (next !== height) setState((s) => (s ? resize(s, next) : s));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <span aria-hidden />
      </div>
    </div>
  );
}

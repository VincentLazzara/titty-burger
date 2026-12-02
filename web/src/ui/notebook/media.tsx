// A note's pictures and sketches in the notebook (WP-10.25, R-32, R-33, 07 §4.7). A picture shows its
// asset's bytes (this browser's copy while it uploads, else the display cache); a picture that is
// not an asset of the item, or cannot be read, is a labelled placeholder and never another picture.
// A sketch shows its PNG; Edit (or a sketch just inserted) opens the drawing pad in its place, and
// Done saves a new PNG and strokes and rewrites only its line.
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { ImageOff, LoaderCircle, PenLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import { parseSketch, type SketchData } from '@/core/notes/sketch';
import { t } from '@/messages/t';
import { cn } from '@/lib/cn';
import { pressableScale } from '@/ui/kit/pressable';
import { SKETCH_ALT, useNotebook } from './context';
import { SketchPad } from './SketchPad';

/** How long a reference waits for its asset row before it says the picture is missing. */
const ROW_GRACE_MS = 4000;

type Shown = { kind: 'loading' } | { kind: 'missing' } | { kind: 'ready'; url: string };

/** An object URL for one of the item's assets, or why there is none. */
function useAssetBlobUrl(id: string | null): Shown {
  const nb = useNotebook();
  const row = id ? nb.assets?.find((a) => a.id === id && a.deleted_at == null) : undefined;
  const sha = (row?.sha256 as string | undefined) ?? null;
  const state = (row?.state as string | undefined) ?? null;
  const [shown, setShown] = useState<{ key: string; value: Shown } | null>(null);
  const [late, setLate] = useState(false);
  const key = `${id}:${sha}:${state}`;

  useEffect(() => {
    if (!id || row) return;
    setLate(false);
    const timer = setTimeout(() => setLate(true), ROW_GRACE_MS);
    return () => clearTimeout(timer);
  }, [id, row]);

  useEffect(() => {
    if (!id || !row) return;
    let alive = true;
    let url: string | null = null;
    void nb.blob(id).then((blob) => {
      if (!alive) return;
      if (!blob) {
        setShown({ key, value: { kind: 'missing' } });
        return;
      }
      url = URL.createObjectURL(blob);
      setShown({ key, value: { kind: 'ready', url } });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
    // The row object changes on every library update; its id, bytes and state (the key) matter.
  }, [key]);

  if (!id) return { kind: 'missing' };
  if (!row) return late ? { kind: 'missing' } : { kind: 'loading' };
  return shown?.key === key ? shown.value : { kind: 'loading' };
}

function Placeholder({ label, loading }: { label: string; loading?: boolean }) {
  return (
    <div className="nb-media-placeholder" role="img" aria-label={label}>
      {loading ? (
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
      ) : (
        <ImageOff aria-hidden className="size-4" />
      )}
      <span>{label}</span>
    </div>
  );
}

export function NoteImageView({ node, selected }: NodeViewProps) {
  const shown = useAssetBlobUrl((node.attrs.asset as string | null) ?? null);
  const alt = (node.attrs.alt as string) || t('notebook.image.alt');
  return (
    <NodeViewWrapper
      className="nb-media"
      data-selected={selected ? '' : undefined}
      data-note-image={node.attrs.asset}
      data-drag-handle=""
    >
      {shown.kind === 'ready' ? (
        <img src={shown.url} alt={alt} className="nb-image img-fade" draggable={false} />
      ) : shown.kind === 'loading' ? (
        <Placeholder label={t('notebook.image.loading')} loading />
      ) : (
        <Placeholder label={t('notebook.image.missing')} />
      )}
    </NodeViewWrapper>
  );
}

export function SketchView({
  node,
  selected,
  updateAttributes,
  deleteNode,
  editor,
}: NodeViewProps) {
  const nb = useNotebook();
  const png = (node.attrs.png as string | null) ?? null;
  const dataId = (node.attrs.data as string | null) ?? null;
  // A sketch just inserted has no assets yet: it opens drawing.
  const [editing, setEditing] = useState(png === null && !nb.readOnly);
  const [initial, setInitial] = useState<SketchData | null>(null);
  const [opening, setOpening] = useState(false);
  const shown = useAssetBlobUrl(png);
  const alt = (node.attrs.alt as string) || t('sketch.alt');

  const edit = async () => {
    if (nb.readOnly) return;
    setOpening(true);
    const blob = dataId ? await nb.blob(dataId) : null;
    const data = blob ? parseSketch(await blob.text()) : null;
    setOpening(false);
    setInitial(data);
    setEditing(true);
  };

  if (editing) {
    return (
      <NodeViewWrapper className="nb-media nb-sketch-editing" data-sketch-editing="">
        <SketchPad
          initial={initial}
          onCancel={() => {
            setEditing(false);
            if (!png) deleteNode();
            else editor.commands.focus();
          }}
          onDone={async (data) => {
            if (!data.strokes.length) {
              setEditing(false);
              if (!png) deleteNode();
              return;
            }
            try {
              const ids = await nb.saveSketch(data);
              updateAttributes({ png: ids.png, data: ids.data, alt: node.attrs.alt || SKETCH_ALT });
              setEditing(false);
            } catch {
              nb.fail(t('sketch.failed'));
            }
          }}
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      className="nb-media nb-sketch"
      data-selected={selected ? '' : undefined}
      data-sketch={png ?? ''}
      data-drag-handle=""
    >
      {shown.kind === 'ready' ? (
        <img src={shown.url} alt={alt} className="nb-sketch-image img-fade" draggable={false} />
      ) : shown.kind === 'loading' ? (
        <Placeholder label={t('notebook.image.loading')} loading />
      ) : (
        <Placeholder label={t('sketch.missing')} />
      )}
      {!nb.readOnly && (
        <button
          type="button"
          className={cn('nb-sketch-edit', pressableScale)}
          data-nb-own=""
          onClick={() => void edit()}
          aria-busy={opening || undefined}
          contentEditable={false}
        >
          {opening ? (
            <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
          ) : (
            <PenLine aria-hidden className="size-3.5" />
          )}
          {t('sketch.edit')}
        </button>
      )}
    </NodeViewWrapper>
  );
}

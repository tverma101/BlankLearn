import { useRef, useState } from 'react';
import type { CardPair } from '../cardIO';
import { plain } from '../../core/card-text';
import { normalizeAnswer } from '../../core/normalize';
import { occlusionMarkdown, saveMedia, sweepOrphanMediaSoon } from '../media';

type Box = { x: number; y: number; w: number; h: number; label: string };
type Point = { x: number; y: number };

type Props = {
  room: number;
  existing: readonly (CardPair & { fullDefinition?: string })[];
  onAdd: (cards: CardPair[]) => void;
  onCancel: () => void;
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const boxCount = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;

/** Draw labelled rectangles on a diagram; every rectangle becomes one flashcard. */
export default function OcclusionMaker({ room, existing, onAdd, onCancel }: Props) {
  const [asset, setAsset] = useState<{ id: string; url: string } | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drawing, setDrawing] = useState<{ start: Point; box: Box } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  /** Every picture stored here; those no card ends up using are swept on close. */
  const pickedIds = useRef<string[]>([]);
  const close = () => sweepOrphanMediaSoon(pickedIds.current);

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    if (!picked.type.startsWith('image/')) {
      setProblem('Choose an image file.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const saved = await saveMedia(picked, picked.name);
      pickedIds.current.push(saved.id);
      setAsset({ id: saved.id, url: saved.dataUrl });
      setBoxes([]);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not store that image.');
    } finally {
      setBusy(false);
    }
  };

  const pointFor = (event: React.PointerEvent): Point | null => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height)
    };
  };

  const boxBetween = (start: Point, end: Point): Box => ({
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
    label: ''
  });

  const begin = (event: React.PointerEvent) => {
    if (!asset || busy) return;
    const start = pointFor(event);
    if (!start) return;
    event.preventDefault();
    surface.current?.setPointerCapture?.(event.pointerId);
    setDrawing({ start, box: { ...boxBetween(start, start), label: '' } });
  };

  const move = (event: React.PointerEvent) => {
    if (!drawing) return;
    const end = pointFor(event);
    if (!end) return;
    setDrawing({ start: drawing.start, box: { ...boxBetween(drawing.start, end), label: '' } });
  };

  const finish = () => {
    if (!drawing) return;
    if (drawing.box.w >= 0.015 && drawing.box.h >= 0.015) {
      setBoxes((rows) => [...rows, { ...drawing.box, label: `Label ${rows.length + 1}` }]);
    }
    setDrawing(null);
  };

  const makeCards = () => {
    if (!asset) return;
    const labels = boxes.map((box) => box.label.trim());
    if (!boxes.length) {
      setProblem('Draw at least one box on the image.');
      return;
    }
    if (labels.some((label) => !label)) {
      setProblem('Name every hidden label.');
      return;
    }
    const key = (label: string) => normalizeAnswer(plain(label));
    if (new Set(labels.map(key)).size !== labels.length) {
      setProblem('Hidden labels need different names.');
      return;
    }
    // Two boxes over the same spot would make the same card term; the set
    // keeps only one of them, so the second label would vanish silently.
    const terms = boxes.map((box) => occlusionMarkdown(asset.id, box));
    if (new Set(terms.map((term) => key(term))).size !== terms.length) {
      setProblem('Two boxes cover the same spot. Move or remove the duplicate box.');
      return;
    }
    const usedTerms = new Set(existing.map((card) => key(card.term)));
    if (terms.some((term) => usedTerms.has(key(term)))) {
      setProblem('Another card already covers that spot. Move or remove the duplicate box.');
      return;
    }
    const used = new Set(existing.map((card) => key(card.fullDefinition ?? card.definition)));
    const repeated = labels.find((label) => used.has(key(label)));
    if (repeated) {
      setProblem(`Another card already uses “${repeated}”.`);
      return;
    }
    if (boxes.length > room) {
      setProblem(`This set has room for ${room} more ${room === 1 ? 'card' : 'cards'}; remove ${boxes.length - room} ${boxes.length - room === 1 ? 'box' : 'boxes'}.`);
      return;
    }
    onAdd(terms.map((term, index) => ({ term, definition: labels[index] as string })));
    close();
  };

  return (
    <section className="card sheet occlusion-maker" aria-labelledby="occlusion-heading">
      <div className="card-head">
        <h3 id="occlusion-heading" className="card-title">
          Image occlusion
        </h3>
        <button type="button" className="btn btn-link" disabled={busy} onClick={() => file.current?.click()}>
          {busy ? 'Storing…' : asset ? 'Change image' : 'Choose image'}
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-label="Occlusion image file"
          onChange={(event) => {
            void openFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      {!asset ? (
        <div
          className="occlusion-empty"
          onDragOver={(event) => {
            if ([...event.dataTransfer.types].includes('Files')) event.preventDefault();
          }}
          onDrop={(event) => {
            const picked = [...event.dataTransfer.files].find((item) => item.type.startsWith('image/'));
            if (picked) {
              event.preventDefault();
              void openFile(picked);
            }
          }}
        >
          <p>Choose or drop a labelled diagram, then draw a box over each answer.</p>
        </div>
      ) : (
        <>
          <p className="meta">Drag over each label. Name the labels below, then add them as cards.</p>
          <div
            ref={surface}
            className="occlusion-surface"
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={() => setDrawing(null)}
          >
            <img className="media-img occlusion-img" src={asset.url} alt="Diagram being occluded" draggable={false} />
            {boxes.map((box, index) => (
              <span
                key={index}
                className="occlusion-box"
                style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
              >
                {index + 1}
              </span>
            ))}
            {drawing && (
              <span
                className="occlusion-box is-drawing"
                style={{
                  left: `${drawing.box.x * 100}%`,
                  top: `${drawing.box.y * 100}%`,
                  width: `${drawing.box.w * 100}%`,
                  height: `${drawing.box.h * 100}%`
                }}
              />
            )}
          </div>
          {boxes.length > 0 && (
            <ol className="occlusion-labels">
              {boxes.map((box, index) => (
                <li key={index}>
                  <label>
                    <span className="field-label">Label {index + 1}</span>
                    <input
                      className="text-input"
                      value={box.label}
                      onChange={(event) =>
                        setBoxes((rows) => rows.map((row, rowIndex) => (rowIndex === index ? { ...row, label: event.target.value } : row)))
                      }
                    />
                  </label>
                  <button type="button" className="btn btn-link btn-danger" onClick={() => setBoxes((rows) => rows.filter((_, rowIndex) => rowIndex !== index))}>
                    Remove
                  </button>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!asset || !boxes.length || busy} onClick={makeCards}>
          Add {boxCount(boxes.length)}
        </button>
        <button type="button" className="btn btn-link" onClick={() => {
            onCancel();
            close();
          }}>
          Cancel
        </button>
      </div>
    </section>
  );
}

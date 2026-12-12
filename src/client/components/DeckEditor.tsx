import { useCallback, useEffect, useRef, useState } from 'react';
import { DECK_LAYOUTS, DECK_MAX_POINTS, DECK_SLIDE_CAPS, deckStore, MAX_DECK_SLIDES, type Deck } from '../decks';
import {
  SLIDE_LAYOUT_FIELDS,
  blankSlide,
  cloneSlide,
  deleteSlide,
  duplicateSlide,
  insertSlide,
  moveSlide,
  normalizeSlide,
  normalizeSlides,
  sameSlides,
  slideLabel,
  updateSlide,
  type SlideField
} from '../deckSlides';
import { useSaveProblem } from '../saveHealth';
import { readSlide, type Layout, type Slide } from '../visuals/artifacts/design';
import { SlideFace } from './visuals/artifacts/design';
import type { ToastValue } from './Toast';

type Props = {
  deck: Deck;
  showToast: (t: ToastValue) => void;
  onDone: () => void;
};

const LAYOUT_LABEL: Record<Layout, string> = {
  title: 'Title slide',
  section: 'Section heading',
  points: 'Points',
  split: 'Text and visual',
  visual: 'Visual',
  quote: 'Quote',
  big: 'Big number'
};

const FIELD_LABEL: Record<SlideField, string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  points: 'Points (one per line)',
  body: 'Body text',
  visual: 'Visual (Markdown)',
  quote: 'Quote',
  by: 'Attribution',
  big: 'Big text',
  notes: 'Speaker notes'
};

/** Run after this render, so focus lands on the control just changed. */
const afterFrame = (run: () => void) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
};

/**
 * Edit mode for one saved presentation: the slide list, a form for the
 * selected slide, and a live preview drawn by the same SlideFace the
 * reader uses. Edits save themselves (debounced, and flushed when the
 * learner switches slide, presses Done, hides the tab or leaves), in
 * the spirit of NotePage: typed text stays in this component's draft,
 * and a change made elsewhere is never silently overwritten — saving
 * stops and asks instead.
 */
export default function DeckEditor({ deck, showToast, onDone }: Props) {
  const deckId = deck.id;
  const [slides, setSlides] = useState<Slide[]>(() => deck.slides.map(cloneSlide));
  const [selected, setSelected] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const saveProblem = useSaveProblem();

  const draftRef = useRef(slides);
  draftRef.current = slides;
  /** The slides as last read from or written to the store: what an outside change is measured against. */
  const baseRef = useRef<Slide[]>(normalizeSlides(deck.slides));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conflictRef = useRef(false);
  const mountedRef = useRef(true);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const at = Math.min(selected, slides.length - 1);
  const slide = slides[at]!;
  const atLimit = slides.length >= MAX_DECK_SLIDES;

  const flush = useCallback((): boolean => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (conflictRef.current) return false;
    const fresh = deckStore.get(deckId);
    if (!fresh) return false;
    const freshSlides = normalizeSlides(fresh.slides);
    if (!sameSlides(freshSlides, baseRef.current)) {
      conflictRef.current = true;
      setConflict(true);
      return false;
    }
    const wanted = normalizeSlides(draftRef.current);
    if (sameSlides(wanted, baseRef.current)) {
      setDirty(false);
      return true;
    }
    baseRef.current = wanted;
    deckStore.change(deckId, (d) => ({ ...d, slides: wanted.map(cloneSlide), updatedAt: Date.now() }));
    setDirty(false);
    return true;
  }, [deckId]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flushRef.current(), 500);
  }, []);

  /** Take a new working list: shown at once, saved after a short pause. */
  const applyDraft = useCallback(
    (next: Slide[]) => {
      draftRef.current = next;
      setSlides(next);
      setDirty(true);
      schedule();
    },
    [schedule]
  );

  // An outside change to the slides (another tab, a restore) stops the
  // autosave instead of being overwritten; our own saves match baseRef.
  const storedSlides = deck.slides;
  useEffect(() => {
    if (conflictRef.current) return;
    const fresh = normalizeSlides(storedSlides);
    if (!sameSlides(fresh, baseRef.current) && !sameSlides(fresh, normalizeSlides(draftRef.current))) {
      conflictRef.current = true;
      setConflict(true);
    }
  }, [storedSlides]);

  // Flush on the way out and when the tab hides, so typed text is not lost.
  useEffect(() => {
    mountedRef.current = true;
    headingRef.current?.focus({ preventScroll: false });
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flushRef.current();
    };
    const onPageHide = () => flushRef.current();
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      flushRef.current();
    };
  }, []);

  const focusSlideButton = (index: number) =>
    afterFrame(() => document.querySelector<HTMLElement>(`[data-deck-slide="${index}"]`)?.focus({ preventScroll: false }));
  const focusTitleField = () => afterFrame(() => document.getElementById('deck-slide-title')?.focus({ preventScroll: false }));

  const select = (index: number) => {
    flush();
    setSelected(index);
  };

  const addAfter = () => {
    if (atLimit) return;
    applyDraft(insertSlide(draftRef.current, at + 1, blankSlide()));
    setSelected(at + 1);
    focusTitleField();
  };

  const duplicate = () => {
    if (atLimit) return;
    applyDraft(duplicateSlide(draftRef.current, at));
    setSelected(at + 1);
    focusTitleField();
  };

  const removeSelected = () => {
    const draft = draftRef.current;
    if (draft.length <= 1) return;
    const removed = cloneSlide(draft[at]!);
    const removedAt = at;
    const next = deleteSlide(draft, at);
    applyDraft(next);
    const neighbour = Math.min(removedAt, next.length - 1);
    setSelected(neighbour);
    focusSlideButton(neighbour);
    showToast({
      text: 'Slide deleted.',
      undo: () => {
        if (mountedRef.current) {
          const restored = insertSlide(draftRef.current, removedAt, removed);
          draftRef.current = restored;
          setSlides(restored);
          setSelected(Math.min(removedAt, restored.length - 1));
          setDirty(true);
          schedule();
          focusSlideButton(Math.min(removedAt, restored.length - 1));
        } else {
          deckStore.change(deckId, (d) => ({ ...d, slides: insertSlide(d.slides, removedAt, removed), updatedAt: Date.now() }));
        }
      }
    });
  };

  const move = (dir: -1 | 1) => {
    const next = moveSlide(draftRef.current, at, dir);
    if (sameSlides(next, draftRef.current)) return;
    applyDraft(next);
    setSelected(at + dir);
    focusSlideButton(at + dir);
  };

  const patch = (change: Partial<Slide>) => applyDraft(updateSlide(draftRef.current, at, change));

  const done = () => {
    if (flush()) onDone();
  };

  const keepMine = () => {
    const fresh = deckStore.get(deckId);
    if (fresh) baseRef.current = normalizeSlides(fresh.slides);
    conflictRef.current = false;
    setConflict(false);
    flush();
  };

  const loadTheirs = () => {
    const fresh = deckStore.get(deckId);
    if (!fresh) return;
    const theirs = fresh.slides.map(cloneSlide);
    draftRef.current = theirs;
    baseRef.current = normalizeSlides(theirs);
    setSlides(theirs);
    setSelected((s) => Math.min(s, theirs.length - 1));
    setDirty(false);
    conflictRef.current = false;
    setConflict(false);
    if (timerRef.current) clearTimeout(timerRef.current);
  };

  const caps = DECK_SLIDE_CAPS;
  // Through the reader's own parser, so the preview never shows a layout or a visual the finished slide will not.
  const stored = normalizeSlide(slide);
  const preview = readSlide(stored, at === 0) ?? { ...stored, visual: '' };
  const fieldControl = (field: SlideField) => {
    const label = FIELD_LABEL[field];
    if (field === 'points')
      return (
        <label key={field} className="deck-edit-field">
          {label}
          <textarea
            className="text-input"
            aria-label={`Points for slide ${at + 1}`}
            rows={Math.min(8, Math.max(3, slide.points.length + 1))}
            value={slide.points.join('\n')}
            placeholder={'One point per line'}
            onChange={(event) => patch({ points: event.target.value.split('\n') })}
          />
          <span className="deck-edit-hint">One point per line, up to {DECK_MAX_POINTS}.</span>
        </label>
      );
    if (field === 'body' || field === 'visual' || field === 'notes')
      return (
        <label key={field} className="deck-edit-field">
          {label}
          <textarea
            className="text-input"
            aria-label={`${label} for slide ${at + 1}`}
            rows={field === 'visual' ? 6 : field === 'body' ? 4 : 3}
            maxLength={caps[field]}
            value={slide[field]}
            placeholder={field === 'visual' ? '```chart\n…\n```' : undefined}
            onChange={(event) => patch({ [field]: event.target.value } as Partial<Slide>)}
          />
          {field === 'visual' && (
            <span className="deck-edit-hint">
              {stored.visual.trim() && !preview.visual
                ? 'This cannot be drawn yet, so the slide leaves it out. Use one chart or diagram code block.'
                : 'One chart or diagram code block.'}
            </span>
          )}
        </label>
      );
    if (field === 'quote')
      return (
        <label key={field} className="deck-edit-field">
          {label}
          <textarea
            className="text-input"
            aria-label={`Quote for slide ${at + 1}`}
            rows={3}
            maxLength={caps.quote}
            value={slide.quote}
            onChange={(event) => patch({ quote: event.target.value })}
          />
        </label>
      );
    return (
      <label key={field} className="deck-edit-field">
        {label}
        <input
          {...(field === 'title' ? { id: 'deck-slide-title' } : {})}
          className="text-input"
          aria-label={`${label} for slide ${at + 1}`}
          maxLength={caps[field]}
          value={slide[field]}
          onChange={(event) => patch({ [field]: event.target.value } as Partial<Slide>)}
        />
      </label>
    );
  };

  const status = conflict
    ? 'Not saved'
    : saveProblem
      ? 'Not saved — storage may be full. Your changes are still on screen.'
      : dirty
        ? 'Unsaved changes'
        : 'Saved';

  return (
    <div className="deck-editor">
      <div className="deck-edit-bar">
        <h3 ref={headingRef} tabIndex={-1} className="deck-edit-heading">
          Edit slides
        </h3>
        <span className="meta" role="status">
          {status}
        </span>
        <span className="grow" />
        <button type="button" className="btn btn-primary" onClick={done}>
          Done
        </button>
      </div>

      {conflict && (
        <div className="alert alert-error deck-edit-conflict" role="alert">
          <p>
            This presentation changed in another tab or window while you were editing. Your edits are still on screen and have not
            been saved over it.
          </p>
          <div className="deck-actions">
            <button type="button" className="btn btn-outline btn-sm" onClick={keepMine}>
              Keep my edits
            </button>
            <button type="button" className="btn btn-link btn-sm" onClick={loadTheirs}>
              Load the changed version
            </button>
          </div>
        </div>
      )}

      <div className="deck-edit-layout">
        <div className="deck-edit-list-col">
          <ul className="deck-slide-list" aria-label="Slides">
            {slides.map((s, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="deck-slide-item"
                  data-deck-slide={i}
                  aria-current={i === at ? 'true' : undefined}
                  aria-label={`Slide ${i + 1}: ${slideLabel(s, i)}`}
                  onClick={() => select(i)}
                >
                  <span className="deck-slide-n" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="deck-slide-name">{slideLabel(s, i)}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="deck-slide-actions" role="group" aria-label={`Actions for slide ${at + 1}`}>
            <button type="button" className="btn btn-outline btn-sm" aria-label={`Add a slide after slide ${at + 1}`} disabled={atLimit} onClick={addAfter}>
              Add slide
            </button>
            <button type="button" className="btn btn-outline btn-sm" aria-label={`Duplicate slide ${at + 1}`} disabled={atLimit} onClick={duplicate}>
              Duplicate
            </button>
            <button type="button" className="btn btn-outline btn-sm" aria-label={`Move slide ${at + 1} up`} disabled={at === 0} onClick={() => move(-1)}>
              Move up
            </button>
            <button type="button" className="btn btn-outline btn-sm" aria-label={`Move slide ${at + 1} down`} disabled={at === slides.length - 1} onClick={() => move(1)}>
              Move down
            </button>
            <button type="button" className="btn btn-link btn-danger btn-sm" aria-label={`Delete slide ${at + 1}`} disabled={slides.length <= 1} onClick={removeSelected}>
              Delete slide
            </button>
          </div>
          {atLimit && <p className="deck-edit-hint">This presentation already has {MAX_DECK_SLIDES} slides, the maximum.</p>}
          {slides.length <= 1 && <p className="deck-edit-hint">A presentation needs at least one slide.</p>}
        </div>

        <div className="deck-edit-form-col">
          <div className="deck-edit-preview">
            <h4 className="deck-edit-preview-title">Preview</h4>
            <div className={`dz-frame dz-theme dz-theme-${deck.theme}`}>
              <div
                className="dz-stage"
                role="group"
                aria-roledescription="slide"
                aria-label={`Slide ${at + 1} of ${slides.length} preview${preview.title ? `: ${preview.title}` : ''}`}
              >
                <SlideFace slide={preview} n={at + 1} total={slides.length} />
              </div>
            </div>
          </div>

          <form
            className="deck-edit-form"
            aria-label={`Slide ${at + 1} settings`}
            onSubmit={(event) => event.preventDefault()}
          >
            <label className="deck-edit-field">
              Layout
              <select
                className="text-input"
                aria-label={`Layout for slide ${at + 1}`}
                value={slide.layout}
                onChange={(event) => patch({ layout: event.target.value as Layout })}
              >
                {DECK_LAYOUTS.map((layout) => (
                  <option key={layout} value={layout}>
                    {LAYOUT_LABEL[layout]}
                  </option>
                ))}
              </select>
            </label>
            {SLIDE_LAYOUT_FIELDS[slide.layout].map(fieldControl)}
            {fieldControl('notes')}
          </form>
        </div>
      </div>
    </div>
  );
}

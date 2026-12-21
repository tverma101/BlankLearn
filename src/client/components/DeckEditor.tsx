import { memo, useCallback, useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { STARTER_CHART, STARTER_DIAGRAM, writeChart } from '../deckChart';
import { DECK_LAYOUTS, DECK_SLIDE_CAPS, deckStore, MAX_DECK_SLIDES, UNTITLED_DECK, type Deck } from '../decks';
import { blankSlide, cloneSlide, deleteSlide, duplicateSlide, insertSlide, moveSlide, normalizeSlides, sameSlides, shownSlide, slideLabel, updateSlide } from '../deckSlides';
import { useSaveProblem } from '../saveHealth';
import type { Layout, Slide } from '../visuals/artifacts/design';
import DeckCanvas from './DeckCanvas';
import DeckVisual from './DeckVisual';
import type { ToastValue } from './Toast';
import { Presenter, SlideFace } from './visuals/artifacts/design';

type Props = {
  deck: Deck;
  showToast: (t: ToastValue) => void;
  onDone: () => void;
};

const LAYOUT_LABEL: Record<Layout, string> = {
  title: 'Title',
  section: 'Section',
  points: 'Points',
  split: 'Points and visual',
  visual: 'Visual',
  quote: 'Quote',
  big: 'Big number'
};

/** Each layout as a 48×27 sketch. */
const LAYOUT_SKETCH: Record<Layout, string> = {
  title: 'M8 11h26v4H8zM8 18h16v2H8zM0 0h2v27H0z',
  section: 'M12 11h24v4H12z',
  points: 'M6 5h20v3H6zM6 12h2v2H6zM11 12h26v2H11zM6 17h2v2H6zM11 17h22v2H11zM6 22h2v2H6zM11 22h24v2H11z',
  split: 'M6 5h18v3H6zM6 12h15v2H6zM6 17h13v2H6zM6 22h15v2H6zM27 19h3v5h-3zM32 14h3v10h-3zM37 11h3v13h-3z',
  visual: 'M6 4h18v3H6zM9 18h5v6H9zM17 13h5v11h-5zM25 16h5v8h-5zM33 10h5v14h-5z',
  quote: 'M8 7h2v13H8zM13 8h24v3H13zM13 13h19v3H13zM13 18h9v1.5h-9z',
  big: 'M8 6h5v12H8zM16 6h10v3H16zM23 9h3v3h-3zM16 12h10v3H16zM16 15h3v3h-3zM8 21h22v2H8z'
};

const ICON = {
  add: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  trash: 'M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  undo: 'M8 5L4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h3',
  open: 'M7 10l5 5 5-5',
  play: 'M7 4.5l12 7.5-12 7.5z'
} as const;

const Icon = ({ name }: { name: keyof typeof ICON }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICON[name]} />
  </svg>
);

const Tool = ({ icon, label, keys, disabled, onClick }: { icon: keyof typeof ICON; label: string; keys?: string; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="deck-tool" aria-label={label} title={keys ? `${label} (${keys})` : label} disabled={disabled} onClick={onClick}>
    <Icon name={icon} />
  </button>
);

/** A button that opens the layouts as pictures, as a slide tool's layout gallery does. */
function LayoutMenu({ label, current, disabled, children, onPick }: { label: string; current?: Layout; disabled?: boolean; children: ReactNode; onPick: (layout: Layout) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    (root.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? root.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    } else if (event.key === 'Tab') setOpen(false);
    else {
      const items = [...(root.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
      const now = items.indexOf(document.activeElement as HTMLElement);
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : step ? (now + step + items.length) % items.length : -1;
      if (next < 0) return;
      event.preventDefault();
      items[next]?.focus();
    }
  };
  return (
    <div className="deck-menu-wrap" ref={root}>
      <button ref={button} type="button" className="deck-tool is-wide" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}>
        {children}
        <Icon name="open" />
      </button>
      {open && (
        <div id={id} className="deck-menu" role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {DECK_LAYOUTS.map((layout) => (
            <button
              key={layout}
              type="button"
              tabIndex={-1}
              role={current ? 'menuitemradio' : 'menuitem'}
              aria-checked={current ? layout === current : undefined}
              onClick={() => {
                setOpen(false);
                onPick(layout);
              }}
            >
              <svg viewBox="0 0 48 27" aria-hidden="true">
                <path d={LAYOUT_SKETCH[layout]} fill="currentColor" />
              </svg>
              {LAYOUT_LABEL[layout]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One slide, small: the finished slide itself, scaled down. Memoised, so typing redraws only the slide typed on. */
const Thumb = memo(function Thumb({ slide, index, total, theme }: { slide: Slide; index: number; total: number; theme: string }) {
  return (
    <span className={`deck-thumb dz-theme dz-theme-${theme}`} aria-hidden="true" inert>
      <span className="dz-stage">
        <SlideFace slide={shownSlide(slide, index)} n={index + 1} total={total} />
      </span>
    </span>
  );
});

type Snap = { slides: Slide[]; at: number };
const MOD = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘' : 'Ctrl+';
/** Typing in one place within this long of the last key undoes as one step. */
const TYPING_MS = 1200;

/** Run after this render, so focus lands on what was just changed. */
const afterFrame = (run: () => void) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
};

/**
 * Edit mode for one saved presentation, laid out like a slide tool: the
 * slides down the side, a toolbar, the slide itself to type on, and speaker
 * notes under it. Edits save themselves (debounced, and flushed when the
 * learner switches slide, presses Done, hides the tab or leaves), in the
 * spirit of NotePage: typed text stays in this component's draft, and a
 * change made elsewhere is never silently overwritten; saving stops and asks.
 */
export default function DeckEditor({ deck, showToast, onDone }: Props) {
  const deckId = deck.id;
  const [slides, setSlides] = useState<Slide[]>(() => deck.slides.map(cloneSlide));
  const [selected, setSelected] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ from: number; to: number } | null>(null);
  const saveProblem = useSaveProblem();

  const draftRef = useRef(slides);
  draftRef.current = slides;
  /** The slides as last read from or written to the store: what an outside change is measured against. */
  const baseRef = useRef<Slide[]>(normalizeSlides(deck.slides));
  /** The name this editor gave an untitled deck, which follows its first slide until the learner names it. */
  const autoTitle = useRef<string | null>(deck.title === UNTITLED_DECK ? UNTITLED_DECK : null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conflictRef = useRef(false);
  const mountedRef = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const past = useRef<Snap[]>([]);
  const future = useRef<Snap[]>([]);
  const pendingDelete = useRef<{ slide: Slide; active: boolean } | null>(null);
  const typing = useRef({ field: '', at: 0 });

  const at = Math.min(selected, slides.length - 1);
  const slide = slides[at]!;
  const total = slides.length;
  const atLimit = total >= MAX_DECK_SLIDES;

  const flush = useCallback((): boolean => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (conflictRef.current) return false;
    const fresh = deckStore.get(deckId);
    if (!fresh) return false;
    if (!sameSlides(normalizeSlides(fresh.slides), baseRef.current)) {
      conflictRef.current = true;
      setConflict(true);
      return false;
    }
    const wanted = normalizeSlides(draftRef.current);
    if (!sameSlides(wanted, baseRef.current)) {
      baseRef.current = wanted;
      let { title } = fresh;
      if (autoTitle.current === title) title = autoTitle.current = draftRef.current[0]!.title.trim() || UNTITLED_DECK;
      deckStore.change(deckId, (d) => ({ ...d, title, slides: wanted.map(cloneSlide), updatedAt: Date.now() }));
    }
    setDirty(false);
    return true;
  }, [deckId]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  /** Show a new working list at once and save it after a short pause. */
  const show = (next: Slide[], to: number) => {
    draftRef.current = next;
    setSlides(next);
    setSelected(Math.max(0, Math.min(to, next.length - 1)));
    setDirty(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flushRef.current(), 500);
  };
  /** An edit that can be undone. `field` joins a run of typing in one place into one step. */
  const edit = (next: Slide[], to = at, field = '') => {
    const now = Date.now();
    const key = field && `${at}:${field}`;
    if (!key || key !== typing.current.field || now - typing.current.at > TYPING_MS) past.current = [...past.current.slice(-99), { slides: draftRef.current, at }];
    typing.current = { field: key, at: now };
    future.current = [];
    show(next, to);
  };
  const travel = (from: typeof past, into: typeof past) => {
    const snap = from.current.at(-1);
    if (!snap) return;
    // History can restore a deleted slide before its toast expires. Retire
    // that toast rather than inserting a second copy when it is clicked.
    const deletion = pendingDelete.current;
    if (deletion && snap.slides.includes(deletion.slide)) deletion.active = false;
    from.current = from.current.slice(0, -1);
    into.current = [...into.current, { slides: draftRef.current, at }];
    typing.current = { field: '', at: 0 };
    show(snap.slides, snap.at);
  };
  const undo = () => travel(past, future);
  const redo = () => travel(future, past);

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

  const focusSlide = () => afterFrame(() => rootRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus());
  /** The first thing to type on the slide. */
  const focusText = () => afterFrame(() => rootRef.current?.querySelector<HTMLElement>('.deck-canvas textarea')?.focus());

  // Flush on the way out and when the tab hides, so typed text is not lost.
  useEffect(() => {
    mountedRef.current = true;
    // A new deck is ready to type; on a phone that would cover it with the keyboard.
    if (autoTitle.current && window.matchMedia?.('(hover: hover)').matches) focusText();
    else focusSlide();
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

  // Keep the selected thumbnail in its list's view, without moving the page.
  useEffect(() => {
    const item = rootRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    const list = item?.parentElement;
    if (!item || !list) return;
    const above = item.offsetTop - list.scrollTop;
    const before = item.offsetLeft - list.scrollLeft;
    if (above < 0) list.scrollTop = item.offsetTop;
    else if (above + item.offsetHeight > list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    if (before < 0) list.scrollLeft = item.offsetLeft;
    else if (before + item.offsetWidth > list.clientWidth) list.scrollLeft = item.offsetLeft + item.offsetWidth - list.clientWidth;
  }, [at, total]);

  const select = (index: number) => {
    flush();
    setSelected(Math.max(0, Math.min(index, total - 1)));
  };
  const add = (layout: Layout) => {
    if (atLimit) return;
    edit(insertSlide(slides, at + 1, blankSlide(layout)), at + 1);
    focusText();
  };
  const duplicate = () => {
    if (!atLimit) edit(duplicateSlide(slides, at), at + 1);
  };
  const remove = () => {
    if (total <= 1) return;
    const gone = slide;
    const goneAt = at;
    if (pendingDelete.current) pendingDelete.current.active = false;
    const deletion = { slide: gone, active: true };
    pendingDelete.current = deletion;
    edit(deleteSlide(slides, at), at);
    focusSlide();
    showToast({
      text: 'Slide deleted.',
      undo: () => {
        if (!deletion.active) return;
        deletion.active = false;
        // After Done, the editor is gone: put the slide back in the saved deck.
        if (mountedRef.current) undoDelete.current(goneAt, gone);
        else deckStore.change(deckId, (d) => ({ ...d, slides: insertSlide(d.slides, goneAt, normalizeSlides([gone])[0]), updatedAt: Date.now() }));
      }
    });
  };
  // Through a ref: the toast outlives this render, and must edit the list as it is by then.
  const undoDelete = useRef((_at: number, _slide: Slide) => {});
  undoDelete.current = (goneAt, gone) => {
    edit(insertSlide(draftRef.current, goneAt, gone), goneAt);
    focusSlide();
  };
  const move = (to: number) => {
    if (to >= 0 && to < total && to !== at) edit(moveSlide(slides, at, to), to);
  };
  const patch = (change: Partial<Slide>, field: string) => edit(updateSlide(slides, at, change), at, field);
  const addVisual = (kind: 'chart' | 'diagram') => patch({ visual: kind === 'chart' ? writeChart(STARTER_CHART) : STARTER_DIAGRAM }, '');
  const editVisual = () => {
    const panel = document.getElementById('deck-visual-panel');
    panel?.scrollIntoView?.({ block: 'nearest' });
    panel?.querySelector<HTMLElement>('td input, textarea')?.focus({ preventScroll: true });
  };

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
    if (pendingDelete.current) pendingDelete.current.active = false;
    const theirs = fresh.slides.map(cloneSlide);
    draftRef.current = theirs;
    baseRef.current = normalizeSlides(theirs);
    past.current = [];
    future.current = [];
    setSlides(theirs);
    setSelected((s) => Math.min(s, theirs.length - 1));
    setDirty(false);
    conflictRef.current = false;
    setConflict(false);
    if (timerRef.current) clearTimeout(timerRef.current);
  };

  const goTo = useCallback((n: number) => setPresenting(Math.max(0, Math.min(draftRef.current.length - 1, n))), []);
  const stopPresenting = useCallback(() => {
    setPresenting((n) => {
      if (n !== null) setSelected(n);
      return null;
    });
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    // React bubbles the show's keys up through its portal; the show handles its own.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (event.ctrlKey && key === 'y') {
      event.preventDefault();
      redo();
    } else if (event.ctrlKey && key === 'm') {
      event.preventDefault();
      add(slide.layout === 'title' ? 'points' : slide.layout);
    } else if (event.key === 'Escape' && (event.target as HTMLElement).closest('.deck-canvas')) {
      event.preventDefault();
      event.stopPropagation();
      focusSlide();
    }
  };
  const onListKey = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step) {
      event.preventDefault();
      if (event.altKey) move(at + step);
      else select(at + step);
      focusSlide();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      select(event.key === 'Home' ? 0 : total - 1);
      focusSlide();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      focusText();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      duplicate();
      focusSlide();
    }
  };
  /** Where a dragged slide would land: before or after the one under the pointer, by its middle. */
  const onDragOver = (index: number) => (event: DragEvent<HTMLElement>) => {
    if (!drop) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    const list = event.currentTarget.parentElement!;
    const sideways = getComputedStyle(list).flexDirection === 'row';
    const after = sideways ? event.clientX > box.left + box.width / 2 : event.clientY > box.top + box.height / 2;
    const to = index + (after ? 1 : 0);
    if (to !== drop.to) setDrop({ ...drop, to });
  };
  const onDrop = (event: DragEvent) => {
    if (!drop) return;
    event.preventDefault();
    const to = drop.to > drop.from ? drop.to - 1 : drop.to;
    setDrop(null);
    if (to !== drop.from) edit(moveSlide(slides, drop.from, to), to);
  };

  const status = conflict
    ? 'Not saved'
    : saveProblem
      ? 'Not saved — storage may be full. Your changes are still on screen.'
      : dirty
        ? 'Saving…'
        : 'Saved';

  return (
    <div className="deck-editor" ref={rootRef} role="region" aria-label="Slide editor" onKeyDown={onKeyDown}>
      <div className="deck-bar" role="toolbar" aria-label="Slide tools">
        <button type="button" className="deck-tool is-wide is-new" aria-label="New slide" title="New slide (Ctrl+M)" disabled={atLimit} onClick={() => add(slide.layout === 'title' ? 'points' : slide.layout)}>
          <Icon name="add" />
          <span>New slide</span>
        </button>
        <LayoutMenu label="New slide with a layout" disabled={atLimit} onPick={add}>
          {null}
        </LayoutMenu>
        <LayoutMenu label="Slide layout" current={slide.layout} onPick={(layout) => patch({ layout }, '')}>
          <svg className="deck-bar-sketch" viewBox="0 0 48 27" aria-hidden="true">
            <path d={LAYOUT_SKETCH[slide.layout]} fill="currentColor" />
          </svg>
          <span>Layout</span>
        </LayoutMenu>
        <span className="deck-bar-rule" />
        <Tool icon="copy" label="Duplicate slide" disabled={atLimit} onClick={duplicate} />
        <Tool icon="trash" label="Delete slide" disabled={total <= 1} onClick={remove} />
        <Tool icon="up" label="Move slide earlier" disabled={at === 0} onClick={() => move(at - 1)} />
        <Tool icon="down" label="Move slide later" disabled={at === total - 1} onClick={() => move(at + 1)} />
        <span className="deck-bar-rule" />
        <Tool icon="undo" label="Undo" keys={`${MOD}Z`} disabled={!past.current.length} onClick={undo} />
        <Tool icon="redo" label="Redo" keys={`${MOD === '⌘' ? '⇧⌘' : 'Ctrl+Shift+'}Z`} disabled={!future.current.length} onClick={redo} />
        <span className="grow" />
        <span className="meta deck-status" role="status">
          {status}
        </span>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setPresenting(at)}>
          <Icon name="play" />
          Present
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={done}>
          Done
        </button>
      </div>

      {conflict && (
        <div className="alert alert-error deck-edit-conflict" role="alert">
          <p>This presentation changed in another tab or window while you were editing. Your edits are still on screen and have not been saved over it.</p>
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

      <div className="deck-work">
        <ul className="deck-thumbs" role="listbox" aria-label="Slides" onKeyDown={onListKey} onDrop={onDrop} onDragOver={(event) => drop && event.preventDefault()}>
          {slides.map((s, i) => (
            <li
              key={i}
              role="option"
              tabIndex={i === at ? 0 : -1}
              aria-selected={i === at}
              aria-label={`Slide ${i + 1}: ${slideLabel(s)}`}
              className={drop && drop.from !== drop.to && drop.from + 1 !== drop.to ? (drop.to === i ? 'is-drop-before' : drop.to === total && i === total - 1 ? 'is-drop-after' : undefined) : undefined}
              draggable
              onClick={() => select(i)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', slideLabel(s));
                setDrop({ from: i, to: i });
              }}
              onDragOver={onDragOver(i)}
              onDragEnd={() => setDrop(null)}
            >
              <span className="deck-thumb-n" aria-hidden="true">
                {i + 1}
              </span>
              <Thumb slide={s} index={i} total={total} theme={deck.theme} />
            </li>
          ))}
        </ul>

        <div className="deck-desk">
          <DeckCanvas key={at} slide={slide} n={at + 1} total={total} theme={deck.theme} onPatch={patch} onAddVisual={addVisual} onEditVisual={editVisual} />
          {atLimit && <p className="deck-hint">This presentation has {MAX_DECK_SLIDES} slides, the most it can hold.</p>}
          {(slide.layout === 'split' || slide.layout === 'visual') && slide.visual !== '' && (
            <DeckVisual key={`v${at}`} n={at + 1} visual={slide.visual} onChange={(visual) => patch({ visual }, 'visual')} />
          )}
          <label className="deck-panel deck-notes">
            <span>Speaker notes</span>
            <textarea
              className="text-input"
              aria-label={`Speaker notes for slide ${at + 1}`}
              placeholder="What to say on this slide. Only you see these."
              rows={3}
              maxLength={DECK_SLIDE_CAPS.notes}
              value={slide.notes}
              onChange={(event) => patch({ notes: event.target.value }, 'notes')}
            />
          </label>
        </div>
      </div>

      {presenting !== null && <Presenter spec={{ title: deck.title, theme: deck.theme, slides: slides.map(shownSlide) }} at={presenting} go={goTo} onClose={stopPresenting} />}
    </div>
  );
}

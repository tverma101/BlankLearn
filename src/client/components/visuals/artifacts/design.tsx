import { useCallback, useContext, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Markdown from '../../Markdown';
import { printViaBrowser } from '../../../print';
import { DrawAll } from '../../../useNearViewport';
import { MAP_H, MAP_W, parseMap, parsePoster, parseSlides, slideText, type PosterSpec, type Slide, type SlidesSpec, type Theme } from '../../../visuals/artifacts/design';
import { Actions, Btn, Rich, tone, useKept, useParsed, type ArtifactProps, type ViewProps } from './shared';
import { MarkdownSourceContext, useVisualHost } from '../context';
import '../../../styles/print.css';
import '../../../styles/design.css';

const themeClass = (theme: Theme) => `dz-theme dz-theme-${theme}`;

/** Wait for the charts inside a printout to finish drawing (or give up after `capMs`), then print. */
function printWhenDrawn(root: string, title: string, onDone: () => void, capMs = 5000): () => void {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    const area = document.querySelector(root);
    const waiting = area?.querySelector('.vis-placeholder, .vis-lazy');
    if (area && (!waiting || Date.now() - started >= capMs)) printViaBrowser(title, onDone);
    else timer = setTimeout(tick, 60);
  };
  timer = setTimeout(tick, 30);
  return () => clearTimeout(timer);
}

/** A printout: mounted off screen so its charts can measure themselves, printed, then removed. */
function Printout({ className, title, onDone, children }: { className: string; title: string; onDone: () => void; children: ReactNode }) {
  useEffect(() => printWhenDrawn(`.${className.split(' ').join('.')}`, title, onDone), [className, title, onDone]);
  return createPortal(
    <DrawAll.Provider value>
      <div className={`print-area ${className}`} aria-hidden="true">
        {children}
      </div>
    </DrawAll.Provider>,
    document.body
  );
}

// --- slides ----------------------------------------------------------------------------

function Points({ items }: { items: string[] }) {
  return items.length ? (
    <ul className="dz-points">
      {items.map((p, i) => (
        <li key={i}>
          <Rich>{p}</Rich>
        </li>
      ))}
    </ul>
  ) : null;
}

/** One slide, laid out for its content. Sizes follow the slide's width, so it reads the same in the card, full screen and on paper. Exported for the deck editor's thumbnails. */
export function SlideFace({ slide, n, total }: { slide: Slide; n: number; total: number }) {
  const { layout } = slide;
  let face: ReactNode;
  if (layout === 'title' || layout === 'section') {
    face = (
      <div className="dz-center">
        <h3 className="dz-h1">
          <Rich>{slide.title}</Rich>
        </h3>
        {slide.subtitle && (
          <p className="dz-sub">
            <Rich>{slide.subtitle}</Rich>
          </p>
        )}
      </div>
    );
  } else if (layout === 'quote' || layout === 'big') {
    face = (
      <div className="dz-center">
        {slide.title && (
          <h3 className="dz-h2">
            <Rich>{slide.title}</Rich>
          </h3>
        )}
        {layout === 'quote' ? (
          <blockquote className="dz-quote">
            <Rich>{`“${slide.quote.replace(/^["“]|["”]$/g, '')}”`}</Rich>
            {slide.by && <cite>— {slide.by}</cite>}
          </blockquote>
        ) : (
          <p className="dz-big">{slide.big}</p>
        )}
        {slide.subtitle && (
          <p className="dz-sub">
            <Rich>{slide.subtitle}</Rich>
          </p>
        )}
        <Points items={slide.points} />
      </div>
    );
  } else {
    const text = layout !== 'visual' && (slide.points.length > 0 || slide.body);
    face = (
      <>
        {slide.title && (
          <h3 className="dz-h2">
            <Rich>{slide.title}</Rich>
          </h3>
        )}
        {slide.subtitle && (
          <p className="dz-sub is-under">
            <Rich>{slide.subtitle}</Rich>
          </p>
        )}
        <div className={`dz-cols${text && slide.visual ? ' is-split' : ''}`}>
          {text && (
            <div className="dz-text">
              <Points items={slide.points} />
              {slide.body && <Markdown text={slide.body} />}
            </div>
          )}
          {slide.visual && (layout === 'split' || layout === 'visual') && (
            <div className="dz-visual">
              <Markdown text={slide.visual} />
            </div>
          )}
        </div>
      </>
    );
  }
  return (
    <div className={`dz-slide is-${layout}`}>
      {face}
      <span className="dz-num" aria-hidden="true">
        {n} / {total}
      </span>
    </div>
  );
}

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown']);
const PREV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp']);

/** The deck's own keys: arrows and Page Up/Down step, Home and End jump. Not while typing or inside a chart. */
function stepFor(e: { key: string; target: EventTarget | null }, at: number, total: number): number | null {
  const el = e.target as HTMLElement | null;
  if (el?.closest?.('input, textarea, select, [contenteditable="true"], .dz-visual')) return null;
  if (NEXT_KEYS.has(e.key)) return Math.min(total - 1, at + 1);
  if (PREV_KEYS.has(e.key)) return Math.max(0, at - 1);
  if (e.key === 'Home') return 0;
  if (e.key === 'End') return total - 1;
  return null;
}

/** Full screen (or a full-window overlay where full screen isn't allowed), in a portal so no scroll box can clip it. */
export function Presenter({ spec, at, go, onClose }: { spec: SlidesSpec; at: number; go: (n: number) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState(false);
  const titleId = useId();
  const total = spec.slides.length;
  const slide = spec.slides[at]!;
  const atRef = useRef(at);
  atRef.current = at;

  useEffect(() => {
    const el = ref.current;
    const before = document.activeElement as HTMLElement | null;
    el?.focus();
    let wasFull = false;
    const onFull = () => {
      if (document.fullscreenElement === el) wasFull = true;
      else if (wasFull) onClose();
    };
    document.addEventListener('fullscreenchange', onFull);
    if (el && document.fullscreenEnabled && el.requestFullscreen) el.requestFullscreen().catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Ours, not the chat dock's: Escape here only ends the show.
        e.stopPropagation();
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && el) {
        const stops = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, [tabindex]:not([tabindex="-1"])')];
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (first && last && (!el.contains(document.activeElement) || (e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last))) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
        return;
      }
      const next = e.key === ' ' && !(e.target as HTMLElement | null)?.closest?.('button') ? Math.min(total - 1, atRef.current + 1) : stepFor(e, atRef.current, total);
      if (next !== null) {
        e.preventDefault();
        go(next);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFull);
      if (document.fullscreenElement === el) document.exitFullscreen?.().catch(() => undefined);
      before?.focus?.();
    };
  }, [go, onClose, total]);

  return createPortal(
    <div ref={ref} className={`dz-present ${themeClass(spec.theme)}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <h2 id={titleId} className="sr-only">
        Presenting {spec.title}
      </h2>
      <div
        className="dz-present-stage"
        onClick={(e) => {
          // A click on the slide moves on, unless it was on something in it.
          if (!(e.target as HTMLElement).closest('button, a, input, .vis')) go(Math.min(total - 1, at + 1));
        }}
      >
        <div className="dz-stage" role="group" aria-roledescription="slide" aria-label={`Slide ${at + 1} of ${total}${slide.title ? `: ${slide.title}` : ''}`}>
          <SlideFace slide={slide} n={at + 1} total={total} />
        </div>
      </div>
      {notes && slide.notes && (
        <div className="dz-present-notes">
          <Markdown text={slide.notes} />
        </div>
      )}
      <div className="dz-present-bar">
        <button type="button" className="dz-bar-btn" onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous slide">
          ←
        </button>
        <span className="dz-count" aria-live="polite">
          {at + 1} / {total}
        </span>
        <button type="button" className="dz-bar-btn" onClick={() => go(at + 1)} disabled={at === total - 1} aria-label="Next slide">
          →
        </button>
        {spec.slides.some((s) => s.notes) && (
          <button type="button" className="dz-bar-btn" aria-pressed={notes} onClick={() => setNotes(!notes)}>
            Notes
          </button>
        )}
        <button type="button" className="dz-bar-btn" onClick={onClose}>
          Exit
        </button>
      </div>
    </div>,
    document.body
  );
}

function Slides(props: ViewProps) {
  const spec = useParsed(parseSlides, props);
  const [kept, setAt] = useKept('slide', 0);
  const [notes, setNotes] = useKept('notes', false);
  const [outline, setOutline] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const { onSaveDeck } = useVisualHost();
  const [savedId, setSavedId] = useKept<string>('saved', '');
  const [saveFailed, setSaveFailed] = useState(false);
  const presentRef = useRef<HTMLButtonElement>(null);
  /** The reply finishing draws the deck again, which would close a show already open, so Present waits for it. */
  const { live } = useContext(MarkdownSourceContext);
  const total = spec?.slides.length ?? 1;
  const at = Math.min(kept, total - 1);
  const go = useCallback((n: number) => setAt(Math.max(0, Math.min(total - 1, n))), [setAt, total]);
  const stop = useCallback(() => {
    setPresenting(false);
    presentRef.current?.focus();
  }, []);
  const printed = useCallback(() => setPrinting(false), []);
  if (!spec) return null;
  const slide = spec.slides[at]!;
  const hasNotes = spec.slides.some((s) => s.notes);

  const onKey = (e: ReactKeyboardEvent) => {
    // React bubbles the show's keys up through its portal; the show handles its own.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const next = stepFor(e, at, total);
    if (next !== null) {
      e.preventDefault();
      go(next);
    }
  };

  return (
    <div className="dz-deck" onKeyDown={onKey}>
      <div className={`dz-frame ${themeClass(spec.theme)}${props.expanded ? ' is-big' : ''}`}>
        <div className="dz-stage" role="group" aria-roledescription="slide" aria-label={`Slide ${at + 1} of ${total}${slide.title ? `: ${slide.title}` : ''}`} tabIndex={0}>
          <SlideFace slide={slide} n={at + 1} total={total} />
        </div>
      </div>
      <div className="dz-nav">
        <Btn onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous slide">
          ←
        </Btn>
        <span className="dz-count" aria-live="polite">
          Slide {at + 1} of {total}
        </span>
        <Btn onClick={() => go(at + 1)} disabled={at === total - 1} aria-label="Next slide">
          →
        </Btn>
        <span className="dz-nav-gap" />
        <button ref={presentRef} type="button" className="btn btn-sm btn-primary" disabled={live} title={live ? 'Ready when the reply is finished' : undefined} onClick={() => setPresenting(true)}>
          Present
        </button>
      </div>
      {notes && (
        <div className="dz-notes" aria-label="Speaker notes">
          {slide.notes ? <Markdown text={slide.notes} /> : <p className="dz-muted">No notes for this slide.</p>}
        </div>
      )}
      {outline && (
        <ol className="dz-outline" aria-label="All slides">
          {spec.slides.map((s, i) => (
            <li key={i}>
              <button type="button" aria-current={i === at ? 'true' : undefined} onClick={() => go(i)}>
                <span className="dz-outline-n">{i + 1}</span>
                <span>{s.title || s.big || s.quote || `Slide ${i + 1}`}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <Actions ask={`About slide ${at + 1} of my “${spec.title}” deck:\n${slideText(slide)}\nCan you explain this slide more simply, and suggest what to say?`}>
        <Btn onClick={() => setOutline(!outline)} aria-expanded={outline}>
          All slides
        </Btn>
        {hasNotes && (
          <Btn onClick={() => setNotes(!notes)} aria-expanded={notes}>
            Speaker notes
          </Btn>
        )}
        <Btn onClick={() => setPrinting(true)} disabled={printing}>
          {printing ? 'Preparing…' : 'Print or PDF'}
        </Btn>
        {onSaveDeck &&
          (savedId ? (
            <a className="btn btn-sm btn-outline" href={`#/deck/${savedId}`}>
              Saved · Open in Notes
            </a>
          ) : (
            <Btn
              onClick={() => {
                const id = onSaveDeck(spec);
                setSaveFailed(!id);
                if (id) setSavedId(id);
              }}
            >
              Save to Notes
            </Btn>
          ))}
        {saveFailed && (
          <span className="dz-muted" role="alert">
            Couldn’t save this deck. Storage may be full.
          </span>
        )}
      </Actions>
      {presenting && <Presenter spec={spec} at={at} go={go} onClose={stop} />}
      {printing && (
        <Printout className="dz-print dz-print-deck" title={spec.title || 'Slides'} onDone={printed}>
          {spec.slides.map((s, i) => (
            <section key={i} className="dz-print-page">
              <div className={themeClass(spec.theme)}>
                <div className="dz-stage">
                  <SlideFace slide={s} n={i + 1} total={total} />
                </div>
              </div>
              {notes && s.notes && <p className="dz-print-notes">{s.notes}</p>}
            </section>
          ))}
        </Printout>
      )}
    </div>
  );
}

// --- poster ----------------------------------------------------------------------------

function PosterFace({ spec, covered, onReveal }: { spec: PosterSpec; covered?: readonly boolean[]; onReveal?: (i: number) => void }) {
  return (
    <div className={`dz-poster ${themeClass(spec.theme)}`}>
      <header className="dz-poster-head">
        <h3 className="dz-h1">
          <Rich>{spec.title}</Rich>
        </h3>
        {spec.subtitle && (
          <p className="dz-sub">
            <Rich>{spec.subtitle}</Rich>
          </p>
        )}
      </header>
      {spec.stats.length > 0 && (
        <dl className="dz-stats">
          {spec.stats.map((s, i) => (
            <div key={i} className="dz-stat" style={{ '--dz-tone': tone(i) } as CSSProperties}>
              <dt>
                <Rich>{s.label}</Rich>
              </dt>
              <dd>{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="dz-sections">
        {spec.sections.map((s, i) => (
          <section key={i} className="dz-section" style={{ '--dz-tone': tone(i) } as CSSProperties}>
            <h4>
              <Rich>{s.heading}</Rich>
            </h4>
            {covered?.[i] ? (
              <button type="button" className="dz-cover" onClick={() => onReveal?.(i)}>
                What’s under “{s.heading}”? Say it, then tap to check
              </button>
            ) : (
              <>
                <Points items={s.points} />
                {s.body && (
                  <p>
                    <Rich>{s.body}</Rich>
                  </p>
                )}
              </>
            )}
          </section>
        ))}
      </div>
      {spec.callout && (
        <p className="dz-callout">
          <Rich>{spec.callout}</Rich>
        </p>
      )}
      {spec.footer && <p className="dz-footer">{spec.footer}</p>}
    </div>
  );
}

function Poster(props: ViewProps) {
  const spec = useParsed(parsePoster, props);
  const [covered, setCovered] = useKept<boolean[] | null>('covered', null);
  const [printing, setPrinting] = useState(false);
  const printed = useCallback(() => setPrinting(false), []);
  if (!spec) return null;
  const left = covered ? covered.filter(Boolean).length : 0;
  return (
    <div className="dz-poster-wrap">
      <PosterFace spec={spec} {...(covered ? { covered, onReveal: (i: number) => setCovered(covered.map((c, j) => (j === i ? false : c))) } : {})} />
      {covered && (
        <p className="dz-muted" aria-live="polite">
          {left ? `${left} of ${spec.sections.length} still covered.` : 'All uncovered. Nice work.'}
        </p>
      )}
      <Actions ask={`Quiz me on my “${spec.title}” poster: ${spec.sections.map((s) => s.heading).join(', ')}. One question at a time.`}>
        <Btn onClick={() => setCovered(covered ? null : spec.sections.map(() => true))}>{covered ? 'Show everything' : 'Cover the points and test me'}</Btn>
        <Btn onClick={() => setPrinting(true)} disabled={printing}>
          {printing ? 'Preparing…' : 'Print or PDF'}
        </Btn>
      </Actions>
      {printing && (
        <Printout className="dz-print dz-print-poster" title={spec.title} onDone={printed}>
          <PosterFace spec={spec} />
        </Printout>
      )}
    </div>
  );
}

// --- concept map -----------------------------------------------------------------------

type Moved = Record<number, [number, number]>;
const clampX = (x: number) => Math.round(Math.min(MAP_W - 50, Math.max(50, x)));
const clampY = (y: number) => Math.round(Math.min(MAP_H - 24, Math.max(24, y)));

type Pt = readonly [number, number];
/** How far a curve may bow, as a share of its length; earlier bends win ties. */
const BENDS = [0.3, -0.3, 0.55, -0.55, 0.15, -0.15, 0.8, -0.8];

/**
 * A link's curve: straight for a branch. A cross link tries a few bends and
 * keeps the one that stays furthest from the other ideas, so neither it nor
 * its label runs under one. `mid` is where its label sits.
 */
function curve([x1, y1]: Pt, [x2, y2]: Pt, cross: boolean, others: readonly Pt[]) {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const nx = -(y2 - y1) / len;
  const ny = (x2 - x1) / len;
  let bend = 0;
  if (cross) {
    let best = -Infinity;
    for (const k of BENDS) {
      const b = Math.sign(k) * Math.max(50, Math.abs(k) * len);
      const cx = mx + nx * b;
      const cy = my + ny * b;
      // Closest approach to any other idea, in node-sized units (they're wide and short).
      let near = Infinity;
      for (const t of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        const u = 1 - t;
        const px = u * u * x1 + 2 * u * t * cx + t * t * x2;
        const py = u * u * y1 + 2 * u * t * cy + t * t * y2;
        for (const [ox, oy] of others) near = Math.min(near, Math.hypot((px - ox) / 80, (py - oy) / 28));
      }
      if (near > best + 0.25) {
        best = near;
        bend = b;
      }
    }
  }
  return { d: `M${x1},${y1} Q${mx + nx * bend},${my + ny * bend} ${x2},${y2}`, mid: [mx + (nx * bend) / 2, my + (ny * bend) / 2] as const };
}

function ConceptMap(props: ViewProps) {
  const spec = useParsed(parseMap, props);
  const [moved, setMoved] = useKept<Moved>('moved', {});
  const [hidden, setHidden] = useKept<number[] | null>('hidden', null);
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; travel: number } | null>(null);
  const dragged = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const ready = spec !== null;
  useEffect(() => {
    // A map wider than a phone opens on its middle idea, not its left edge.
    const el = scrollRef.current;
    if (ready && el && el.scrollWidth > el.clientWidth) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [ready]);
  if (!spec) return null;

  const pos = (id: number): [number, number] => moved[id] ?? [spec.nodes[id]!.x, spec.nodes[id]!.y];
  const branchOf = (id: number): number => {
    const n = spec.nodes[id]!;
    return n.depth === 2 ? (n.parent ?? 0) : id;
  };
  const toneOf = (id: number) => (id === 0 ? 'var(--fg)' : tone(spec.nodes.filter((n) => n.depth === 1).findIndex((n) => n.id === branchOf(id))));
  const toMap = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = boxRef.current?.getBoundingClientRect();
    if (!r || !r.width) return [0, 0];
    return [((e.clientX - r.left) / r.width) * MAP_W, ((e.clientY - r.top) / r.height) * MAP_H];
  };
  const onDown = (id: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const [x, y] = toMap(e);
    const [nx, ny] = pos(id);
    drag.current = { id, dx: nx - x, dy: ny - y, travel: 0 };
    dragged.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = toMap(e);
    d.travel += Math.abs(e.movementX ?? 0) + Math.abs(e.movementY ?? 0);
    if (d.travel < 4) return;
    dragged.current = true;
    setMoved((m) => ({ ...m, [d.id]: [clampX(x + d.dx), clampY(y + d.dy)] }));
  };
  const onUp = () => {
    drag.current = null;
  };
  const onKey = (id: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const d = delta[e.key];
    if (!d) return;
    e.preventDefault();
    const [x, y] = pos(id);
    setMoved((m) => ({ ...m, [id]: [clampX(x + d[0]), clampY(y + d[1])] }));
  };

  const edges = [
    ...spec.nodes.filter((n) => n.parent !== null).map((n) => ({ from: n.parent as number, to: n.id, label: n.link, cross: false })),
    ...spec.links.map((l) => ({ ...l, cross: true }))
  ];
  const isHidden = (id: number) => hidden?.includes(id) ?? false;
  const left = hidden?.length ?? 0;

  return (
    <div className="dz-map-wrap">
      <div ref={scrollRef} className="dz-map-scroll">
        <div ref={boxRef} className={`dz-map${props.expanded ? ' is-big' : ''}`}>
          <svg className="dz-map-lines" viewBox={`0 0 ${MAP_W} ${MAP_H}`} preserveAspectRatio="none" aria-hidden="true">
            {edges.map((e, i) => (
              <path key={i} d={curve(pos(e.from), pos(e.to), e.cross, e.cross ? spec.nodes.filter((n) => n.id !== e.from && n.id !== e.to).map((n) => pos(n.id)) : []).d} className={e.cross ? 'is-cross' : undefined} style={e.cross ? undefined : { stroke: toneOf(e.to) }} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          {edges.map((e, i) => {
            if (!e.label) return null;
            const [x, y] = curve(pos(e.from), pos(e.to), e.cross, e.cross ? spec.nodes.filter((n) => n.id !== e.from && n.id !== e.to).map((n) => pos(n.id)) : []).mid;
            return (
              <span key={`l${i}`} className={`dz-map-link${e.cross ? ' is-cross' : ''}`} style={{ left: `${(x / MAP_W) * 100}%`, top: `${(y / MAP_H) * 100}%` }}>
                {e.label}
              </span>
            );
          })}
          {spec.nodes.map((n) => {
            const [x, y] = pos(n.id);
            const covered = isHidden(n.id);
            const parent = n.parent !== null ? spec.nodes[n.parent]!.label : '';
            return (
              <button
                key={n.id}
                type="button"
                className={`dz-node is-d${n.depth}${covered ? ' is-covered' : ''}`}
                style={{ left: `${(x / MAP_W) * 100}%`, top: `${(y / MAP_H) * 100}%`, '--dz-tone': toneOf(n.id) } as CSSProperties}
                aria-label={covered ? `Hidden idea${parent ? ` under ${parent}` : ''}. Say it, then press to check.` : `${n.label}${parent ? `, ${n.link ? `${n.link} — ` : ''}from ${parent}` : ''}. Drag or use arrow keys to move.`}
                onPointerDown={onDown(n.id)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onKeyDown={onKey(n.id)}
                onClick={() => {
                  if (dragged.current) {
                    dragged.current = false;
                    return;
                  }
                  if (covered) setHidden((h) => (h ?? []).filter((id) => id !== n.id));
                }}
              >
                {covered ? '?' : n.label}
              </button>
            );
          })}
        </div>
      </div>
      {hidden && (
        <p className="dz-muted" aria-live="polite">
          {left ? `${left} still hidden. Say each one, then tap it to check.` : 'All found. Nice work.'}
        </p>
      )}
      <Actions ask={`Explain how these ideas connect, around “${spec.center}”: ${spec.nodes
        .slice(1)
        .map((n) => n.label)
        .join(', ')}.`}>
        <Btn onClick={() => setHidden(hidden ? null : spec.nodes.filter((n) => n.depth > 0).map((n) => n.id))}>{hidden ? 'Show every label' : 'Hide the labels and test me'}</Btn>
        {Object.keys(moved).length > 0 && <Btn onClick={() => setMoved({})}>Tidy layout</Btn>}
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { slides: Slides, poster: Poster, map: ConceptMap };

export default function DesignArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}


import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DECK_MAX_POINTS, DECK_SLIDE_CAPS } from '../decks';
import { visualFence, type Slide } from '../visuals/artifacts/design';
import Markdown from './Markdown';
import { Rich } from './visuals/artifacts/shared';

/** Text that looks different once drawn: emphasis, code, math, links. */
const HAS_MARKS = /[*_`$\\~[<&]/;
/** The stand-in names a new deck or an emptied slide is saved under: typing replaces them. */
const STAND_IN = /^Untitled (slide|presentation)$/;

type TextProps = {
  id?: string;
  label: string;
  value: string;
  prompt: string;
  max: number;
  /** Return starts a new line; elsewhere a slide's text is one paragraph. */
  lines?: boolean;
  /** How the text is drawn when it isn't being edited, if not as typed. */
  shown?: ReactNode;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  inputRef?: (el: HTMLTextAreaElement | null) => void;
};

/**
 * Text edited where it sits on the slide. A hidden copy of the text gives the
 * box its size, so the textarea takes the slide's own font and grows with it.
 */
function EditText({ id, label, value, prompt, max, lines = false, shown, onChange, onKeyDown, inputRef }: TextProps) {
  const drawn = value.trim() ? (shown ?? (HAS_MARKS.test(value) ? <Rich>{value}</Rich> : null)) : null;
  return (
    <div className={`deck-text${drawn ? ' is-drawn' : ''}`} data-text={value || prompt}>
      <textarea
        ref={inputRef}
        id={id}
        rows={1}
        aria-label={label}
        placeholder={prompt}
        value={value}
        maxLength={max}
        onFocus={(event) => {
          if (STAND_IN.test(event.target.value)) event.target.select();
        }}
        onChange={(event) => onChange(lines ? event.target.value : event.target.value.replace(/\s*\n\s*/g, ' '))}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === 'Enter' && !lines && !event.nativeEvent.isComposing) event.preventDefault();
        }}
      />
      {drawn && (
        <div className="deck-text-drawn" aria-hidden="true" inert>
          {drawn}
        </div>
      )}
    </div>
  );
}

/** The slide's bullets: Return adds one, Backspace at the start joins it to the one above, a pasted list becomes bullets. */
function EditPoints({ points, n, onChange, onPasteTooLong }: { points: string[]; n: number; onChange: (points: string[]) => void; onPasteTooLong: () => void }) {
  const rows = points.length ? points : [''];
  const inputs = useRef<Array<HTMLTextAreaElement | null>>([]);
  const caret = useRef<{ row: number; at: number } | null>(null);
  useLayoutEffect(() => {
    const to = caret.current;
    if (!to) return;
    caret.current = null;
    const el = inputs.current[to.row];
    el?.focus();
    el?.setSelectionRange(to.at, to.at);
  });

  const put = (next: string[], row: number, at: number) => {
    caret.current = { row, at };
    onChange(next);
  };
  const paste = (row: number, text: string, from: number, to: number) => {
    const value = rows[row]!;
    const added = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
      .filter(Boolean);
    const all = [...rows.slice(0, row), ...added, ...rows.slice(row + 1)];
    all[row] = value.slice(0, from) + (added[0] ?? '');
    const last = row + added.length - 1;
    const at = all[last]!.length;
    all[last] += value.slice(to);
    // Past the limit, the rest joins the last bullet: the slide fills up but no pasted text vanishes.
    const next = all.length > DECK_MAX_POINTS ? [...all.slice(0, DECK_MAX_POINTS - 1), all.slice(DECK_MAX_POINTS - 1).join(' ')] : all;
    // Reject atomically rather than clipping the original point's suffix or pasted content.
    if (next.some((p) => p.length > DECK_SLIDE_CAPS.point)) {
      onPasteTooLong();
      return;
    }
    put(next, Math.min(last, next.length - 1), at);
  };
  const onKeyDown = (row: number) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart: from, selectionEnd: to } = event.currentTarget;
    const value = rows[row]!;
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (rows.length < DECK_MAX_POINTS) put([...rows.slice(0, row), value.slice(0, from), value.slice(to), ...rows.slice(row + 1)], row + 1, 0);
    } else if (event.key === 'Backspace' && from === 0 && to === 0 && rows.length > 1 && (row > 0 || !value)) {
      event.preventDefault();
      if (row === 0) return put(rows.slice(1), 0, 0);
      const above = rows[row - 1]!;
      if (above.length + value.length <= DECK_SLIDE_CAPS.point) put([...rows.slice(0, row - 1), above + value, ...rows.slice(row + 1)], row - 1, above.length);
    } else if (event.key === 'ArrowUp' && from === 0 && to === 0 && row > 0) {
      event.preventDefault();
      inputs.current[row - 1]?.focus();
    } else if (event.key === 'ArrowDown' && from === value.length && row < rows.length - 1) {
      event.preventDefault();
      inputs.current[row + 1]?.focus();
    }
  };

  return (
    <ul
      className="dz-points"
      onPaste={(event) => {
        const row = inputs.current.indexOf(event.target as HTMLTextAreaElement);
        const text = event.clipboardData.getData('text/plain');
        if (row < 0 || !text.trim().includes('\n')) return;
        event.preventDefault();
        const el = event.target as HTMLTextAreaElement;
        paste(row, text, el.selectionStart, el.selectionEnd);
      }}
    >
      {rows.map((point, i) => (
        <li key={i}>
          <EditText
            inputRef={(el) => {
              inputs.current[i] = el;
            }}
            id={i === 0 ? 'deck-field-points' : undefined}
            label={`Point ${i + 1} on slide ${n}`}
            value={point}
            prompt={i === 0 ? 'Type a point, then press Return for the next' : 'Next point'}
            max={DECK_SLIDE_CAPS.point}
            onChange={(value) => onChange(rows.map((p, j) => (j === i ? value : p)))}
            onKeyDown={onKeyDown(i)}
          />
        </li>
      ))}
    </ul>
  );
}

type Optional = 'title' | 'subtitle' | 'points' | 'body';
/** What each layout can also show, offered under the slide while it is empty. */
const OPTIONAL: Record<Slide['layout'], readonly Optional[]> = {
  title: [],
  section: [],
  points: ['subtitle', 'body'],
  split: ['subtitle', 'body'],
  visual: ['subtitle'],
  quote: ['title', 'subtitle', 'points'],
  big: ['title', 'points']
};
const OPTIONAL_LABEL: Record<Optional, string> = { title: 'Title', subtitle: 'Subtitle', points: 'Points', body: 'Paragraph' };

type Props = {
  slide: Slide;
  n: number;
  total: number;
  theme: string;
  /** `field` names what changed, so typing in one place undoes as one step. */
  onPatch: (change: Partial<Slide>, field: string) => void;
  onAddVisual: (kind: 'chart' | 'diagram') => void;
  onEditVisual: () => void;
};

/**
 * The slide being edited, drawn with the same classes as the finished one
 * (SlideFace in visuals/artifacts/design.tsx) so text is typed at its real
 * size and place. Empty parts show a prompt that the finished slide won't.
 */
export default function DeckCanvas({ slide, n, total, theme, onPatch, onAddVisual, onEditVisual }: Props) {
  const { layout } = slide;
  const [opened, setOpened] = useState<readonly Optional[]>([]);
  const [pasteTooLong, setPasteTooLong] = useState(false);
  const filled = (field: Optional) => (field === 'points' ? slide.points.length > 0 : slide[field] !== '');
  const has = (field: Optional) => !OPTIONAL[layout].includes(field) || filled(field) || opened.includes(field);
  const visual = visualFence(slide.visual);

  const text = (field: 'title' | 'subtitle' | 'body' | 'quote' | 'by' | 'big', label: string, prompt: string, extra: Partial<TextProps> = {}) => (
    <EditText
      id={`deck-field-${field}`}
      label={`${label} on slide ${n}`}
      prompt={prompt}
      value={slide[field]}
      max={DECK_SLIDE_CAPS[field]}
      onChange={(value) => onPatch({ [field]: value }, field)}
      {...extra}
    />
  );
  const title = (cls: string) => has('title') && <div className={cls}>{text('title', 'Title', 'Type a title')}</div>;
  const subtitle = (cls = '') => has('subtitle') && <div className={`dz-sub${cls}`}>{text('subtitle', 'Subtitle', 'Type a subtitle')}</div>;
  const points = has('points') && (
    <EditPoints
      points={slide.points}
      n={n}
      onChange={(next) => {
        setPasteTooLong(false);
        onPatch({ points: next }, 'points');
      }}
      onPasteTooLong={() => setPasteTooLong(true)}
    />
  );

  let face: ReactNode;
  if (layout === 'title' || layout === 'section') {
    face = (
      <div className="dz-center">
        {title('dz-h1')}
        {subtitle()}
      </div>
    );
  } else if (layout === 'quote' || layout === 'big') {
    face = (
      <div className="dz-center">
        {title('dz-h2')}
        {layout === 'quote' ? (
          <blockquote className="dz-quote">
            {text('quote', 'Quote', 'Type the quote', { shown: <Rich>{`“${slide.quote.replace(/^["“]|["”]$/g, '')}”`}</Rich> })}
            <cite className="deck-by">
              <span aria-hidden="true">—</span>
              {text('by', 'Who said it', 'Who said it')}
            </cite>
          </blockquote>
        ) : (
          <div className="dz-big">{text('big', 'Big number', '42%')}</div>
        )}
        {subtitle()}
        {points}
      </div>
    );
  } else {
    const words = layout !== 'visual';
    const picture = layout !== 'points';
    face = (
      <>
        {title('dz-h2')}
        {subtitle(' is-under')}
        <div className={`dz-cols${words && picture ? ' is-split' : ''}`}>
          {words && (
            <div className="dz-text">
              {points}
              {has('body') && <div className="deck-body">{text('body', 'Paragraph', 'Type a paragraph', { lines: true, shown: <Markdown text={slide.body} /> })}</div>}
            </div>
          )}
          {picture && (
            <div className="dz-visual">
              {visual ? (
                <div className="deck-visual">
                  <div inert>
                    <Markdown text={visual} />
                  </div>
                  <button type="button" className="deck-visual-edit" aria-label={`Edit the visual on slide ${n}`} onClick={onEditVisual}>
                    <span>Edit</span>
                  </button>
                </div>
              ) : (
                <div className="deck-visual-empty">
                  {slide.visual.trim() ? (
                    <p>This visual can’t be drawn yet. Check its code below.</p>
                  ) : (
                    <>
                      <button type="button" onClick={() => onAddVisual('chart')}>
                        Add a chart
                      </button>
                      <button type="button" onClick={() => onAddVisual('diagram')}>
                        Add a diagram
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </>
    );
  }

  const more = OPTIONAL[layout].filter((field) => !has(field));
  return (
    <div className="deck-canvas">
      <div className={`dz-frame dz-theme dz-theme-${theme}`}>
        <div className="dz-stage" role="group" aria-label={`Slide ${n} of ${total}`}>
          <div className={`dz-slide is-${layout}`}>
            {face}
            <span className="dz-num" aria-hidden="true">
              {n} / {total}
            </span>
          </div>
        </div>
      </div>
      {pasteTooLong && points && <p className="deck-hint" role="alert">Paste not added: each point can hold {DECK_SLIDE_CAPS.point} characters. Try a shorter list or another slide.</p>}
      {(more.length > 0 || slide.points.length >= DECK_MAX_POINTS) && (
        <div className="deck-more">
          {more.map((field) => (
            <button
              key={field}
              type="button"
              onClick={() => {
                setOpened([...opened, field]);
                requestAnimationFrame(() => document.getElementById(`deck-field-${field}`)?.focus());
              }}
            >
              + {OPTIONAL_LABEL[field]}
            </button>
          ))}
          {slide.points.length >= DECK_MAX_POINTS && <span>That’s {DECK_MAX_POINTS} points, the most one slide holds.</span>}
        </div>
      )}
    </div>
  );
}

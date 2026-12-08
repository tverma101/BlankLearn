import { memo, useEffect, useId, useRef, useState } from 'react';
import { typedMatches } from '../../core/recall';

type Props = {
  /** Plain text to type over (core/recall.ts typingText). */
  text: string;
  value: string;
  onChange: (value: string) => void;
  /** ⌘/Ctrl+Enter. */
  onSubmit?: () => void;
  label: string;
  autoFocus?: boolean;
};

type State = 'ok' | 'bad' | 'todo';

/** A line's characters as runs of one state, so a long note is a few spans, not one per character. */
const Line = memo(function Line({ line, typed, cursor, eol }: { line: string; typed: string; cursor: number; eol: boolean }) {
  const full = eol ? `${line}\n` : line;
  const parts: Array<{ state: State | 'cursor'; text: string }> = [];
  for (let i = 0; i < full.length; i += 1) {
    const want = full[i]!;
    const state: State | 'cursor' = i === cursor ? 'cursor' : i < typed.length ? (typedMatches(want, typed[i]!) ? 'ok' : 'bad') : 'todo';
    // A line end shows as a space, or as ↵ where it is next or was mistyped.
    const shown = want === '\n' ? (state === 'cursor' || state === 'bad' ? '↵' : ' ') : want;
    const last = parts[parts.length - 1];
    if (last && last.state === state && state !== 'cursor') last.text += shown;
    else parts.push({ state, text: shown });
  }
  return (
    <div className="to-line">
      {parts.map((p, i) => (
        <span key={i} className={`to-${p.state}`} data-cursor={p.state === 'cursor' ? '' : undefined}>
          {p.text}
        </span>
      ))}
    </div>
  );
});

/**
 * Typing practice over the text itself: the notes sit in grey, and each
 * character the learner types turns solid (or red when it's wrong) with a
 * cursor on the next one. Keys go to a transparent textarea laid over the
 * text, so mobile keyboards, IME and screen readers work as in any box.
 */
export default function TypeOver({ text, value, onChange, onSubmit, label, autoFocus }: Props) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const descId = useId();

  // Keep the next character in view as the learner types down a long part.
  useEffect(() => {
    const cursor = boxRef.current?.querySelector<HTMLElement>('[data-cursor]');
    if (!cursor || !boxRef.current) return;
    const box = boxRef.current.getBoundingClientRect();
    const at = cursor.getBoundingClientRect();
    if (at.bottom > box.bottom - 24 || at.top < box.top) boxRef.current.scrollTop += at.top - box.top - box.height / 3;
  }, [value.length]);

  const lines = text.split('\n');
  let start = 0;
  const pos = value.length;
  return (
    <div className={`type-over${focused ? ' is-focused' : ''}`} onClick={() => inputRef.current?.focus()}>
      <p id={descId} className="sr-only">
        {text}
      </p>
      <div ref={boxRef} className="to-text" aria-hidden="true">
        {lines.map((line, i) => {
          const from = start;
          const eol = i < lines.length - 1;
          start += line.length + 1;
          const end = from + line.length + (eol ? 1 : 0);
          return (
            <Line
              key={i}
              line={line}
              eol={eol}
              typed={pos > from ? value.slice(from, end) : ''}
              cursor={pos >= from && pos < end ? pos - from : -1}
            />
          );
        })}
      </div>
      <textarea
        ref={inputRef}
        className="to-input"
        value={value}
        aria-label={label}
        aria-describedby={descId}
        autoFocus={autoFocus}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPaste={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
        // Typing always continues at the end, wherever a click lands.
        onSelect={(event) => {
          const box = event.currentTarget;
          if (box.selectionStart !== box.value.length || box.selectionEnd !== box.value.length) box.setSelectionRange(box.value.length, box.value.length);
        }}
        onChange={(event) => onChange(event.target.value.slice(0, text.length))}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSubmit?.();
          }
        }}
      />
      {!focused && (
        <div className="to-hint" aria-hidden="true">
          <span>{value ? 'Click to keep typing' : 'Click here and start typing'}</span>
        </div>
      )}
    </div>
  );
}

/** Characters typed right, and the share of typed characters that were right. */
export function typingScore(text: string, value: string): { right: number; accuracy: number } {
  let right = 0;
  for (let i = 0; i < value.length && i < text.length; i += 1) if (typedMatches(text[i]!, value[i]!)) right += 1;
  return { right, accuracy: value.length ? Math.round((right / value.length) * 100) : 100 };
}

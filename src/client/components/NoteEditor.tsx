import { memo, useMemo, type KeyboardEvent, type RefObject } from 'react';
import { autoCapitals } from '../autoCapitals';
import { fencedLines, markRuns } from '../noteMarks';

/** Past this a copy of the text on every keystroke is felt, so a very long note is plain text. */
const MAX_STYLED_CHARS = 50_000;

/** One source line, coloured. Memoised, so typing redraws only the line being typed. */
const Line = memo(function Line({ text, fenced }: { text: string; fenced: boolean }) {
  if (fenced) return <span className="nm-code">{`${text}\n`}</span>;
  return (
    <>
      {markRuns(text).map((run, i) => (run.kind ? <span key={i} className={`nm-${run.kind}`}>{run.text}</span> : run.text))}
      {'\n'}
    </>
  );
});

type Props = {
  areaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
};

/**
 * The note's Markdown source, with its marks dimmed and headings and bold
 * standing out. It is a plain text box with see-through text over a styled
 * copy of the same text, so what is stored is only ever what was typed. The
 * copy also sets the height: the page scrolls, never a box inside it.
 */
export default function NoteEditor({ areaRef, value, onChange, onBlur, onKeyDown }: Props) {
  const styled = value.length <= MAX_STYLED_CHARS;
  const lines = useMemo(() => (styled ? value.split('\n') : []), [styled, value]);
  const fenced = useMemo(() => fencedLines(lines), [lines]);
  return (
    <div className={`note-edit${styled ? ' is-styled' : ''}`}>
      <textarea
        ref={areaRef}
        className="note-body"
        aria-label="Note body"
        value={value}
        placeholder="Start writing…"
        spellCheck={false}
        {...autoCapitals}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      />
      {styled && (
        <div className="note-mirror" aria-hidden="true">
          {lines.map((line, i) => (
            <Line key={i} text={line} fenced={fenced[i]} />
          ))}
        </div>
      )}
    </div>
  );
}

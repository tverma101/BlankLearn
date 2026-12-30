import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from 'react';
import { autoCapitals } from '../autoCapitals';
import { fencedLines, markRuns } from '../noteMarks';
import type { FormatKind, ToolState } from '../richNote';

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

/** What the page needs of whichever editor is showing: the parts of a text box it uses. */
export type NoteArea = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange: (from: number, to: number) => void;
  focus: (options?: FocusOptions) => void;
  hasFocus: () => boolean;
  /** Where a letter of the note sits on screen. */
  topOf: (at: number) => number | null;
  /** The rich editor formats by what is seen; the plain one leaves it to the page. */
  format?: (kind: FormatKind) => void;
};

export type NoteEditorProps = {
  areaRef: Ref<NoteArea>;
  value: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** What the formatting buttons should show; null when this editor can't tell. */
  onTools?: (state: ToolState | null) => void;
  /** Something the learner should hear about, like a picture that is too big. */
  onProblem?: (text: string) => void;
};

/** Past this the rich editor's upkeep on every key is felt. */
const MAX_RICH_CHARS = 200_000;
type Rich = typeof import('./RichNoteEditor').default;
let rich: Rich | null = null;

/** Fetch the rich editor ahead of its first use. It places the caret by measuring text, which not every browser can. */
export function loadRichEditor(): Promise<Rich | null> {
  if (rich || typeof Range === 'undefined' || !Range.prototype.getClientRects) return Promise.resolve(rich);
  return import('./RichNoteEditor').then((module) => (rich = module.default), () => null);
}

/**
 * The note as it will look, with no Markdown marks. Until that editor has
 * loaded (or when it can't, or the note is huge) the plain one below stands in.
 */
export default function NoteEditor(props: NoteEditorProps) {
  const small = props.value.length <= MAX_RICH_CHARS;
  // Decided once: an editor is never swapped under someone's typing because a note grew.
  const [Rich, setRich] = useState<Rich | null>(() => (small ? rich : null));
  const start = useRef<{ focused: boolean; from: number; to: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Rich || !small) return;
    let gone = false;
    void loadRichEditor().then((editor) => {
      if (gone || !editor) return;
      const box = host.current?.querySelector('textarea');
      if (box) start.current = { focused: document.activeElement === box, from: box.selectionStart, to: box.selectionEnd };
      setRich(() => editor);
    });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the editor opens
  }, []);
  if (Rich) return <Rich {...props} start={start.current} />;
  return <PlainNoteEditor {...props} hostRef={host} />;
}

/** Where a character of the note sits on screen, read off the editor's styled copy. */
function letterTop(copy: Element | null | undefined, at: number): number | null {
  if (!copy) return null;
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const size = node.textContent?.length ?? 0;
    if (left <= size) {
      const range = document.createRange();
      range.setStart(node, left);
      return range.getBoundingClientRect().top;
    }
    left -= size;
  }
  return null;
}

/**
 * The note's Markdown source, with its marks dimmed and headings and bold
 * standing out. It is a plain text box with see-through text over a styled
 * copy of the same text, so what is stored is only ever what was typed. The
 * copy also sets the height: the page scrolls, never a box inside it.
 */
function PlainNoteEditor({ areaRef, value, onChange, onBlur, onKeyDown, hostRef }: NoteEditorProps & { hostRef: RefObject<HTMLDivElement | null> }) {
  const styled = value.length <= MAX_STYLED_CHARS;
  const lines = useMemo(() => (styled ? value.split('\n') : []), [styled, value]);
  const fenced = useMemo(() => fencedLines(lines), [lines]);
  const box = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(areaRef, (): NoteArea => ({
    get value() { return box.current?.value ?? ''; },
    get selectionStart() { return box.current?.selectionStart ?? 0; },
    get selectionEnd() { return box.current?.selectionEnd ?? 0; },
    setSelectionRange: (from, to) => box.current?.setSelectionRange(from, to),
    focus: (options) => box.current?.focus(options),
    hasFocus: () => box.current !== null && document.activeElement === box.current,
    topOf: (at) => letterTop(hostRef.current?.querySelector('.note-mirror'), at)
  }), [hostRef]);
  return (
    <div className={`note-edit${styled ? ' is-styled' : ''}`} ref={hostRef}>
      <textarea
        ref={box}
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

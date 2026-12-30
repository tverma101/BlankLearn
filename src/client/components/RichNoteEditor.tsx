import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import 'katex/dist/katex.min.css';
import { bringIn, formatNote, fromOutside, linkSpot, richNote, setLink, toolState, type FormatKind, type LinkSpot } from '../richNote';
import { richPaste } from '../richPaste';
import { cellTop, cellWatcher, insertTable, openCell, placed, richTables } from '../richTables';
import type { NoteArea, NoteEditorProps } from './NoteEditor';

type Props = NoteEditorProps & {
  /** Where the caret was in the plain editor this one takes over from. */
  start: { focused: boolean; from: number; to: number } | null;
};

/** CodeMirror counts every line break as one letter; so does this. */
const plainBreaks = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The note as it will look, edited in place: what is stored is still only its Markdown. */
export default function RichNoteEditor({ areaRef, value, onChange, onBlur, onTools, onProblem, start }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ value, onChange, onTools, onProblem });
  const [link, setLinkForm] = useState<{ spot: LinkSpot; editor: EditorView; url: string; top: number; left: number } | null>(null);

  /** Bring the document to the note's text, keeping the caret by the same words. */
  const follow = () => {
    const editor = view.current;
    const text = plainBreaks(latest.current.value);
    if (!editor || editor.state.doc.toString() === text) return;
    editor.dispatch(bringIn(editor.state, text));
  };

  useLayoutEffect(() => {
    let last = '';
    /** Light the buttons for wherever the caret is: the note's words, or a table's cell. */
    const tell = () => {
      const note = view.current;
      if (!note) return;
      const now = toolState(note.state, (openCell(note) ?? note).state);
      const key = JSON.stringify(now);
      if (key !== last) latest.current.onTools?.(now);
      last = key;
    };
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: plainBreaks(latest.current.value),
        // Tabbing in carries on from the end, as in any text box.
        selection: { anchor: plainBreaks(latest.current.value).length },
        extensions: [
          richNote(),
          richTables,
          richPaste((problem) => latest.current.onProblem?.(problem)),
          cellWatcher.of(tell),
          // What the page keeps over the note must not cover the line being typed.
          EditorView.scrollMargins.of(() => ({ top: 64, bottom: 64 })),
          EditorView.contentAttributes.of({ class: 'note-body', 'aria-label': 'Note body', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              if (!update.transactions.every((tr) => tr.annotation(fromOutside))) {
                latest.current.onChange(update.state.doc.toString());
                // Text over the size limit is refused: show what the note really holds.
                requestAnimationFrame(follow);
              }
              setLinkForm(null);
            }
            tell();
          })
        ]
      })
    });
    view.current = editor;
    tell();
    if (start) {
      const size = editor.state.doc.length;
      // Focus first: a caret put on a table only goes into its cell in an editor that has the focus.
      if (start.focused) editor.focus();
      editor.dispatch({ selection: { anchor: Math.min(start.from, size), head: Math.min(start.to, size) }, userEvent: 'select', annotations: placed.of(true) });
    }
    return () => {
      view.current = null;
      editor.destroy();
    };
    // The editor lives as long as this does; new text reaches it through `follow`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    latest.current = { value, onChange, onTools, onProblem };
  });
  useLayoutEffect(follow, [value]);
  useEffect(() => () => latest.current.onTools?.(null), []);

  useImperativeHandle(areaRef, (): NoteArea => ({
    get value() { return view.current?.state.doc.toString() ?? latest.current.value; },
    get selectionStart() { return view.current?.state.selection.main.from ?? 0; },
    get selectionEnd() { return view.current?.state.selection.main.to ?? 0; },
    setSelectionRange(from, to) {
      const size = view.current?.state.doc.length ?? 0;
      view.current?.dispatch({ selection: { anchor: Math.min(from, size), head: Math.min(to, size) }, userEvent: 'select', annotations: placed.of(true) });
    },
    focus: () => view.current?.focus(),
    hasFocus: () => Boolean(host.current?.contains(document.activeElement)),
    topOf(at) {
      const editor = view.current;
      if (!editor) return null;
      return cellTop(editor, at) ?? editor.coordsAtPos(Math.min(at, editor.state.doc.length))?.top ?? editor.documentTop + editor.lineBlockAt(at).top;
    },
    format(kind: FormatKind) {
      const note = view.current;
      if (!note) return;
      if (kind === 'undo' || kind === 'redo') return formatNote(note, kind);
      const cell = openCell(note);
      if (kind === 'table') return cell ? cell.focus() : insertTable(note);
      const editor = cell ?? note;
      if (kind !== 'link') {
        formatNote(editor, kind);
        editor.focus();
        return;
      }
      const spot = linkSpot(editor.state);
      if (!spot) return editor.focus();
      const at = editor.coordsAtPos(spot.from);
      const box = host.current!.getBoundingClientRect();
      setLinkForm({ spot, editor, url: spot.url, top: (at?.bottom ?? box.top) - box.top + 6, left: Math.max(0, Math.min((at?.left ?? box.left) - box.left, box.width - 330)) });
    }
  }), []);

  const close = () => {
    setLinkForm(null);
    link?.editor.focus();
  };
  const submit = (event: FormEvent, url = link!.url) => {
    event.preventDefault();
    setLink(link!.editor, link!.spot, url);
    close();
  };

  return (
    <div
      className="note-edit is-rich"
      ref={host}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onBlur(); }}
    >
      {link && (
        <form className="note-link" style={{ top: link.top, left: link.left }} onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
          <input
            className="text-input"
            aria-label="Link address"
            placeholder="Paste or type an address"
            autoFocus
            inputMode="url"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            value={link.url}
            onChange={(event) => setLinkForm({ ...link, url: event.target.value })}
            onBlur={(event) => { if (!event.currentTarget.form?.contains(event.relatedTarget)) setLinkForm(null); }}
          />
          {/* Safari never focuses a pressed button, so the address would lose the focus and close the form before the press lands. */}
          <button type="submit" className="btn btn-primary btn-sm" onMouseDown={(event) => event.preventDefault()}>{link.spot.exists ? 'Save' : 'Add'}</button>
          {link.spot.exists && (
            <button type="button" className="btn btn-link btn-sm" onMouseDown={(event) => event.preventDefault()} onClick={(event) => submit(event, '')}>
              Remove
            </button>
          )}
        </form>
      )}
    </div>
  );
}

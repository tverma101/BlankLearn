/** What pasting and dropping do in the note editor: formatting is kept, an address makes a link, and a picture goes in the note. */
import type { Extension } from '@codemirror/state';
import { EditorView, dropCursor } from '@codemirror/view';
import { htmlToMarkdown } from './htmlMarkdown';
import { saveMedia } from './media';
import { blocks, isPlain, leadOf, linkSpot, setLink } from './richNote';
import { bringsFiles } from './useFileDrop';

const ADDRESS = /^https?:\/\/\S+$/i;

/** Put Markdown in at the caret. A pasted list or heading takes the place of an empty item's own mark. */
function insert(view: EditorView, text: string): void {
  const { state } = view;
  const { main } = state.selection;
  const line = state.doc.lineAt(main.from);
  const lead = leadOf(state, line);
  const bare = main.empty && lead.to > lead.quote && main.head === line.to && !line.text.slice(lead.to).trim();
  const from = bare && /^(?:[-*+]|\d+[.)]|#{1,6}) /.test(text) ? line.from + lead.quote : main.from;
  // Words can't go on straight after a table: the next thing typed would become a row of it.
  const after = main.to === state.doc.length && /^\|.*\|$/.test(text.slice(text.lastIndexOf('\n') + 1)) ? '\n' : '';
  view.dispatch({ changes: { from, to: main.to, insert: text + after }, selection: { anchor: from + text.length + after.length }, userEvent: 'input.paste', scrollIntoView: true });
}

/** Save the pictures and put them on lines of their own. */
async function addPictures(view: EditorView, files: readonly File[], problem: (text: string) => void): Promise<void> {
  for (const file of files) {
    try {
      const { markdown } = await saveMedia(file, file.name.replace(/\.[a-z\d]+$/i, ''));
      // The editor can be gone by the time a big photo is ready.
      if (!view.dom.isConnected) return;
      const { state } = view;
      const line = state.doc.lineAt(state.selection.main.head);
      const alone = !line.text.trim();
      const text = alone ? `${markdown}\n` : `\n\n${markdown}\n`;
      const at = alone ? line.from : line.to;
      view.dispatch({ changes: { from: at, to: line.to, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.picture', scrollIntoView: true });
    } catch (error) {
      problem(error instanceof Error ? error.message : 'Couldn’t add that picture.');
    }
  }
}

const picturesIn = (data: DataTransfer | null): File[] => [...(data?.files ?? [])].filter((file) => file.type.startsWith('image/'));

export const richPaste = (problem: (text: string) => void): Extension => [
  dropCursor(),
  EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData;
      const { state } = view;
      if (!data || state.selection.ranges.length > 1) return false;
      const text = data.getData('text/plain');
      if (isPlain(state, state.doc.lineAt(state.selection.main.from))) return false;
      if (!state.selection.main.empty && ADDRESS.test(text.trim())) {
        const spot = linkSpot(state);
        if (!spot || !spot.label) return false;
        setLink(view, spot, text.trim());
        event.preventDefault();
        return true;
      }
      const html = data.getData('text/html');
      const markdown = html && !ADDRESS.test(text.trim()) ? htmlToMarkdown(html) : null;
      if (markdown) {
        insert(view, markdown);
        event.preventDefault();
        return true;
      }
      const pictures = text.trim() ? [] : picturesIn(data);
      if (!pictures.length) return false;
      event.preventDefault();
      void addPictures(view, pictures, problem);
      return true;
    },
    // Without this the page refuses the files, and no drop ever comes.
    dragover(event) {
      if (!bringsFiles(event)) return false;
      event.preventDefault();
      return true;
    },
    drop(event, view) {
      if (!bringsFiles(event)) return false;
      event.preventDefault();
      const pictures = picturesIn(event.dataTransfer);
      if (!pictures.length) {
        problem('Only pictures can be dropped into a note.');
        return true;
      }
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const { state } = view;
      if (state.field(blocks).kinds[state.doc.lineAt(at ?? state.selection.main.head).number - 1]) {
        problem('A picture can’t go inside code or a formula.');
        return true;
      }
      if (at !== null) view.dispatch({ selection: { anchor: at }, userEvent: 'select' });
      void addPictures(view, pictures, problem);
      return true;
    }
  })
];

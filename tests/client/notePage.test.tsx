// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotePage, { type NotePageProps } from '../../src/client/components/NotePage';
import FolderPicker from '../../src/client/components/FolderPicker';
import { createFolder, folderStore } from '../../src/client/folders';
import { createNote, editNote, noteStore, type Note } from '../../src/client/notes';
import { deckStore } from '../../src/client/decks';
import { persist, resetSaveHealth } from '../../src/client/saveHealth';

type Mocks = { [K in keyof NotePageProps]?: NotePageProps[K] };

function setup(noteId: string, extra: Mocks = {}) {
  const props: NotePageProps = {
    noteId,
    sets: [],
    onBack: vi.fn(),
    onMakeSet: vi.fn(),
    onOpenSet: vi.fn(),
    onDeleted: vi.fn(),
    showToast: vi.fn(),
    ...extra
  };
  return { props, view: render(<NotePage {...props} />) };
}

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('note page', () => {
  it('makes a presentation from the note, in its folder, and opens it', async () => {
    const folder = createFolder('Biology')!;
    const note = createNote({ title: 'Cells', body: '## Parts\n\n- Nucleus holds DNA', folderId: folder.id });
    setup(note.id);
    fireEvent.click(screen.getByRole('button', { name: 'Make a presentation' }));
    await vi.waitFor(() => expect(window.location.hash).toContain('#/deck/'));
    const deck = deckStore.get(window.location.hash.replace('#/deck/', ''));
    expect(deck?.folderId).toBe(folder.id);
    expect(deck?.slides.map((s) => s.title)).toEqual(['Cells', 'Parts']);
    // Making a presentation never changes the note.
    expect(noteStore.get(note.id)?.body).toBe(note.body);
  });

  it('says the note is empty and makes nothing', async () => {
    const note = createNote({ title: 'Empty', body: '' });
    const { props } = setup(note.id);
    fireEvent.click(screen.getByRole('button', { name: 'Make a presentation' }));
    await vi.waitFor(() => expect(props.showToast).toHaveBeenCalledWith({ text: expect.stringContaining('This note is empty') }));
    expect(deckStore.all()).toHaveLength(0);
  });

  it('caps a giant paste into the note body instead of storing it all', () => {
    const note = createNote({ title: 'Big', body: 'The nucleus.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'word '.repeat(300_000) } });
    expect(noteStore.get(note.id)?.body.length).toBeLessThanOrEqual(1_000_000);
    expect(area.value.length).toBeLessThanOrEqual(1_000_000);
  });

  it('says Not saved while the browser refuses writes', () => {
    const note = createNote({ title: 'Cells', body: 'The nucleus.' });
    setup(note.id);
    expect(screen.getByRole('status').textContent).toBe('Saved');
    act(() => {
      persist('blanklearn:test', () => 'x', undefined, null);
    });
    expect(screen.getByRole('status').textContent).toBe('Not saved');
    act(() => resetSaveHealth());
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  it('opens on the stored text and autosaves typing without leaving the field', () => {
    const note = createNote({ title: 'Cells', body: 'The nucleus.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    expect(area.value).toBe('The nucleus.');
    expect(screen.getByLabelText('Note title')).toHaveProperty('value', 'Cells');
    area.focus();
    fireEvent.change(area, { target: { value: 'The mitochondria.' } });
    expect(noteStore.get(note.id)?.body).toBe('The mitochondria.');
    expect(area.value).toBe('The mitochondria.');
    expect(document.activeElement).toBe(area);
    expect(screen.getByRole('status').textContent).toContain('Saved');
    fireEvent.change(screen.getByLabelText('Note title'), { target: { value: 'Organelles' } });
    expect(noteStore.get(note.id)?.title).toBe('Organelles');
  });

  it('does not let another tab overwrite the title while it is being typed', () => {
    const note = createNote({ title: 'Cells', body: 'The nucleus.' });
    setup(note.id);
    const title = screen.getByLabelText('Note title') as HTMLInputElement;
    title.focus();
    fireEvent.change(title, { target: { value: 'Mine' } });
    act(() => editNote(note.id, { title: 'Theirs' }));
    expect(title.value).toBe('Mine');
  });

  it('takes another tab\'s title while the body has focus', () => {
    const note = createNote({ title: 'Cells', body: 'The nucleus.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    act(() => editNote(note.id, { title: 'Theirs' }));
    expect((screen.getByLabelText('Note title') as HTMLInputElement).value).toBe('Theirs');
    expect(area.value).toBe('The nucleus.');
  });

  it('switches between Write and a rendered Read view', () => {
    const note = createNote({ title: 'Cells', body: 'The **mitochondria** makes energy.' });
    setup(note.id);
    expect(screen.getByLabelText('Note body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    expect(screen.queryByLabelText('Note body')).toBeNull();
    const strong = screen.getByText('mitochondria');
    expect(strong.tagName).toBe('STRONG');
    fireEvent.click(screen.getByRole('button', { name: 'Write' }));
    expect(screen.getByLabelText('Note body')).toBeTruthy();
  });

  it('counts words', () => {
    const note = createNote({ body: 'one two three' });
    setup(note.id);
    expect(screen.getByText('3 words')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: '' } });
    expect(screen.getByText('0 words')).toBeTruthy();
  });

  it('bolds the selection from the toolbar and with Ctrl+B', () => {
    const note = createNote({ body: 'The mitochondria makes energy.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(4, 16);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(noteStore.get(note.id)?.body).toBe('The **mitochondria** makes energy.');
    area.setSelectionRange(0, 3);
    fireEvent.keyDown(area, { key: 'b', ctrlKey: true });
    expect(noteStore.get(note.id)?.body).toContain('**The**');
  });

  it('italics, heads, lists, links and codes the selection', () => {
    const note = createNote({ body: 'plain text here' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(0, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Italic' }));
    expect(noteStore.get(note.id)?.body).toBe('*plain* text here');

    area.setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Heading' }));
    expect(noteStore.get(note.id)?.body).toBe('# *plain* text here');

    area.setSelectionRange(0, 2);
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(noteStore.get(note.id)?.body).toBe('- # *plain* text here');

    const again = noteStore.get(note.id)!;
    editBody(again);
    expect(noteStore.get(note.id)?.body).toContain('[plain](https://example.com)');
  });

  it('does not mark the next line when the selection ends at its start', () => {
    const note = createNote({ body: 'alpha\nbeta\ngamma' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    // Select two whole lines, ending where the gamma line begins.
    area.setSelectionRange(0, 'alpha\nbeta\n'.length);
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(noteStore.get(note.id)?.body).toBe('- alpha\n- beta\ngamma');
  });

  it('codes a selection, fenced when it spans lines', () => {
    const note = createNote({ body: 'one\ntwo' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(0, 3);
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(noteStore.get(note.id)?.body).toBe('`one`\ntwo');
    area.setSelectionRange(0, 9);
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(noteStore.get(note.id)?.body).toContain('```');
  });

  function editBody(note: Note) {
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    fireEvent.change(area, { target: { value: 'plain text' } });
    area.setSelectionRange(0, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    expect(note.id).toBeTruthy();
  }

  it('moves the note between folders with the picker', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Cells', body: 'x' });
    setup(note.id);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '' } });
    expect(noteStore.get(note.id)?.folderId).toBeNull();
  });

  it('makes a set only when asked, with the text as it stands', () => {
    const onMakeSet = vi.fn();
    const note = createNote({ title: 'Cells', body: 'draft' });
    setup(note.id, { onMakeSet });
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'edited body' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a study set' }));
    expect(onMakeSet).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, body: 'edited body' }));
  });

  it('offers Update and Open when the note\'s set is still saved', () => {
    const setId = 'abcdef12';
    const note = createNote({ title: 'Cells', body: 'x' });
    noteStore.change(note.id, (n) => ({ ...n, setId }));
    const onOpenSet = vi.fn();
    const onMakeSet = vi.fn();
    setup(note.id, { sets: [{ id: setId, title: 'Cells set' }], onOpenSet, onMakeSet });
    expect(screen.queryByRole('button', { name: 'Make a study set' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open study set' }));
    expect(onOpenSet).toHaveBeenCalledWith(setId);
    fireEvent.click(screen.getByRole('button', { name: 'Update study set' }));
    expect(onMakeSet).toHaveBeenCalled();
  });

  it('falls back to Make a study set when the linked set is gone', () => {
    const note = createNote({ title: 'Cells', body: 'x' });
    noteStore.change(note.id, (n) => ({ ...n, setId: 'abcdef12' }));
    setup(note.id, { sets: [] });
    expect(screen.getByRole('button', { name: 'Make a study set' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open study set' })).toBeNull();
  });

  it('shows Ask AI and Make with AI only when wired', () => {
    const note = createNote({ title: 'Cells', body: 'x' });
    const onAsk = vi.fn();
    const onMakeWithAi = vi.fn();
    setup(note.id, { onAsk, onMakeWithAi });
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make with AI' }));
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ id: note.id }));
    expect(onMakeWithAi).toHaveBeenCalledWith(expect.objectContaining({ id: note.id }));
    cleanup();
    setup(note.id);
    expect(screen.queryByRole('button', { name: 'Ask AI' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make with AI' })).toBeNull();
  });

  it('exports a Markdown file', () => {
    const made = vi.fn(() => 'blob:note');
    const revoked = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL: made, revokeObjectURL: revoked });
    const note = createNote({ title: 'My Cells', body: 'text' });
    setup(note.id);
    fireEvent.click(screen.getByRole('button', { name: 'Export .md' }));
    expect(made).toHaveBeenCalled();
  });

  it('prints only once the rendered Markdown, not the plain-text fallback, is in the print area', async () => {
    const note = createNote({ title: 'Cells', body: 'The **mitochondria** makes energy.' });
    let chatMdAtPrint: boolean | null = null;
    const print = vi.fn(() => {
      chatMdAtPrint = Boolean(document.querySelector('.print-area .print-notes-sheet .chat-md'));
    });
    Object.defineProperty(window, 'print', { value: print, configurable: true });
    setup(note.id);
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    // Printing never fires inside the click: the lazily rendered sheet mounts first.
    expect(print).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(print).toHaveBeenCalled());
    // When the dialog opened, the real rendering — not the Suspense fallback —
    // was what the browser captured.
    expect(chatMdAtPrint).toBe(true);
    expect(document.querySelector('.print-area .print-note-plain')).toBeNull();
    expect(document.title).toBe('Cells');
  });

  it('deletes through the store first, then tells the lead', () => {
    const onDeleted = vi.fn();
    const note = createNote({ title: 'Cells', body: 'x' });
    setup(note.id, { onDeleted });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(noteStore.get(note.id)).toBeUndefined();
    expect(onDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, title: 'Cells' }));
  });

  it('goes back, and says so when the note is missing', () => {
    const onBack = vi.fn();
    const note = createNote({ body: 'x' });
    setup(note.id, { onBack });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
    cleanup();
    setup('zzzzzzzz', { onBack });
    expect(screen.getByText('Note not found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});

describe('FolderPicker', () => {
  it('picks No folder and any folder', () => {
    const biology = createFolder('Biology')!;
    const onChange = vi.fn();
    render(<FolderPicker id="fp" label="Folder" value={null} onChange={onChange} />);
    const select = screen.getByLabelText('Folder');
    expect(select).toBeTruthy();
    fireEvent.change(select, { target: { value: biology.id } });
    expect(onChange).toHaveBeenCalledWith(biology.id);
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('creates and selects a new folder on Enter, inside a form without submitting it', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => {
      e.preventDefault();
    });
    const onChange = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <FolderPicker id="fp2" label="Folder" value={null} onChange={onChange} />
      </form>
    );
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '__new_folder__' } });
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'Chemistry' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    const created = folderStore.all().find((f) => f.name === 'Chemistry');
    expect(created).toBeTruthy();
    expect(onChange).toHaveBeenCalledWith(created!.id);
    expect(screen.queryByLabelText('New folder name')).toBeNull();
  });

  it('cancels a new folder on Escape', () => {
    const onChange = vi.fn();
    render(<FolderPicker id="fp3" value={null} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '__new_folder__' } });
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'Never made' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('New folder name')).toBeNull();
    expect(folderStore.all()).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});

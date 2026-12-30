// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotePage, { wordCount, type NotePageProps } from '../../src/client/components/NotePage';
import FolderPicker from '../../src/client/components/FolderPicker';
import { createFolder, folderStore } from '../../src/client/folders';
import { createNote, editNote, noteMarkdown, noteStore, type Note } from '../../src/client/notes';
import { deckStore } from '../../src/client/decks';
import { persist, resetSaveHealth } from '../../src/client/saveHealth';
import { pickAsk, pickMore } from './moreMenu';

// jsdom does not implement layout ranges; click-to-edit only needs a top for scroll correction.
if (!Range.prototype.getBoundingClientRect) {
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top: 0 }) as DOMRect,
  });
}

type Mocks = { [K in keyof NotePageProps]?: NotePageProps[K] };

function setup(noteId: string, extra: Mocks = {}, opens: 'write' | 'as is' = 'write') {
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
  const view = render(<NotePage {...props} />);
  // A written note opens formatted; these tests are about editing it.
  const write = screen.queryByRole('button', { name: 'Write' });
  if (write && opens === 'write') fireEvent.click(write);
  return { props, view };
}

const openFolderPicker = (title = 'Cells') => {
  fireEvent.click(screen.getByRole('button', { name: `More for ${title}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }));
};

const renderedTextNodes = (filter: (text: string) => boolean): Text[] => {
  const root = document.querySelector('.chat-md');
  if (!root) return [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (filter(node.textContent ?? '')) out.push(node as Text);
  }
  return out;
};

const clickRenderedText = async (node: Text, offset: number): Promise<HTMLTextAreaElement> => {
  window.getSelection()?.setBaseAndExtent(node, offset, node, offset);
  fireEvent.click(node.parentElement as Element);
  const area = (await screen.findByLabelText('Note body')) as HTMLTextAreaElement;
  await vi.waitFor(() => expect(document.activeElement).toBe(area));
  return area;
};

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a note another device changes while it is being typed in', () => {
  const open = (body: string) => {
    const note = createNote({ title: 'Cells', body });
    const { props } = setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    act(() => area.focus());
    const type = (value: string, caret: number) => {
      // As a browser does it: the text and the caret are both there before the event.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
      area.setSelectionRange(caret, caret);
      fireEvent.input(area);
    };
    return { note, props, area, type };
  };

  it('keeps their line and the typing, with the caret where it was', () => {
    const { note, area, type } = open('Intro\n\nEnd');
    act(() => void editNote(note.id, { body: 'Intro\n\nEnd, from the phone' }));
    type('My Intro\n\nEnd', 3);
    expect(noteStore.get(note.id)!.body).toBe('My Intro\n\nEnd, from the phone');
    expect([area.value, area.selectionStart]).toEqual(['My Intro\n\nEnd, from the phone', 3]);
    type('My own Intro\n\nEnd, from the phone', 7);
    expect(noteStore.get(note.id)!.body).toBe('My own Intro\n\nEnd, from the phone');
  });

  it('saves theirs as a second note when both rewrote the same words', () => {
    const { note, props, type } = open('one');
    act(() => void editNote(note.id, { body: 'theirs' }));
    type('mine', 4);
    expect(noteStore.all().map((row) => row.body).sort()).toEqual(['mine', 'theirs']);
    expect(props.showToast).toHaveBeenCalledOnce();
    type('mine too', 8);
    expect(noteStore.all()).toHaveLength(2);
  });
});

describe('note page', () => {
  it('makes a presentation from the note, in its folder, and opens it', async () => {
    const folder = createFolder('Biology')!;
    const note = createNote({ title: 'Cells', body: '## Parts\n\n- Nucleus holds DNA', folderId: folder.id });
    setup(note.id);
    pickMore('Cells', 'Make a presentation');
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
    pickMore('Empty', 'Make a presentation');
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

  it('reconciles a newer stored body when leaving the focused editor', () => {
    const note = createNote({ title: 'Cells', body: 'Old body.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    act(() => editNote(note.id, { body: 'New body from another tab.' }));
    expect(area.value).toBe('Old body.');
    act(() => area.blur());
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    expect(screen.getByText('New body from another tab.')).toBeTruthy();
    expect(noteStore.get(note.id)?.body).toBe('New body from another tab.');
  });

  it('reconciles a newer stored title when leaving its field', () => {
    const note = createNote({ title: 'Cells', body: 'Body.' });
    setup(note.id);
    const title = screen.getByLabelText('Note title') as HTMLInputElement;
    title.focus();
    act(() => editNote(note.id, { title: 'Renamed elsewhere' }));
    expect(title.value).toBe('Cells');
    act(() => title.blur());
    expect(title.value).toBe('Renamed elsewhere');
    expect(noteStore.get(note.id)?.title).toBe('Renamed elsewhere');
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

  it('opens a written note formatted, with Write one press away', () => {
    const note = createNote({ title: 'Cells', body: '## Energy\n\nThe **mitochondria** makes energy.' });
    setup(note.id, {}, 'as is');
    expect(screen.queryByLabelText('Note body')).toBeNull();
    expect(screen.getByText('mitochondria').closest('strong')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Energy' })).toBeTruthy();
    // The title is already the page's own field, so the note does not repeat it.
    expect(screen.queryByRole('heading', { name: 'Cells' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Write' }));
    expect((screen.getByLabelText('Note body') as HTMLTextAreaElement).value).toBe(note.body);
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    expect(screen.queryByLabelText('Note body')).toBeNull();
  });

  it('opens an empty note ready to type', () => {
    setup(createNote({ title: '', body: '' }).id, {}, 'as is');
    expect(screen.getByLabelText('Note body')).toBeTruthy();
  });

  it('edits from a click on the formatted words, but not on a link', async () => {
    const note = createNote({ title: 'Cells', body: 'See [the book](https://example.com) and **mitochondria**.' });
    setup(note.id, {}, 'as is');
    fireEvent.click(screen.getByRole('link', { name: 'the book' }));
    expect(screen.queryByLabelText('Note body')).toBeNull();
    fireEvent.click(screen.getByText('mitochondria'));
    const area = screen.getByLabelText('Note body');
    await vi.waitFor(() => expect(document.activeElement).toBe(area));
    expect(noteStore.get(note.id)?.body).toBe(note.body);
  });

  it('follows generated footnote references and return links within the note without changing its route', async () => {
    const note = createNote({ title: 'References', body: 'First source[^study]. Second source[^study].\n\n[^study]: The supporting passage.' });
    window.location.hash = '#/note/' + note.id;
    setup(note.id, {}, 'as is');
    await screen.findByText('The supporting passage.');
    const refs = document.querySelectorAll<HTMLAnchorElement>('.chat-md a[data-footnote-ref]');
    expect(refs).toHaveLength(2);
    const second = refs[1]!;
    const target = document.querySelector<HTMLElement>('.chat-md li[id^="user-content-fn-"]')!;
    fireEvent.click(second);
    expect(document.activeElement).toBe(target);
    expect(screen.queryByLabelText('Note body')).toBeNull();
    const backs = target.querySelectorAll<HTMLAnchorElement>('a[data-footnote-backref]');
    expect(backs).toHaveLength(2);
    fireEvent.click(backs[1]!);
    expect(document.activeElement).toBe(second);
    expect(window.location.hash).toBe('#/note/' + note.id);
    expect(screen.queryByLabelText('Note body')).toBeNull();
  });

  it('puts the caret in the nested repeated list item that was clicked (#364)', async () => {
    const body = '- Repeated line.\n  - Repeated line.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');

    let nodes = renderedTextNodes((text) => text === 'Repeated line.');
    expect(nodes).toHaveLength(2);
    const area = await clickRenderedText(nodes[1], 3);
    expect(area.selectionStart).toBe(body.lastIndexOf('Repeated line.') + 3);

    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    nodes = renderedTextNodes((text) => text === 'Repeated line.');
    const areaAgain = await clickRenderedText(nodes[0], 3);
    expect(areaAgain.selectionStart).toBe(body.indexOf('Repeated line.') + 3);
  });

  it.each([
    'Repeated  \nline.\n\nRepeatedline.',
    '**Repeated**\n**line**.\n\nRepeatedline.',
  ])('keeps the caret in the clicked paragraph with a line break in %j (#364)', async (body) => {
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated');
    expect(nodes).toHaveLength(1);
    const area = await clickRenderedText(nodes[0], 3);
    expect(area.selectionStart).toBe(body.indexOf('Repeated') + 3);
  });

  it('puts the caret in a repeated loose nested list item (#364)', async () => {
    const body = '- Repeated line.\n\n  - Repeated line.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated line.');
    expect(nodes.length).toBeGreaterThan(1);
    const area = await clickRenderedText(nodes[nodes.length - 1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated line.') + 3));
  });

  it('puts the caret in a repeated loose sibling list item (#364)', async () => {
    const body = '- Repeated line.\n\nInterlude.\n\n- Repeated line.\n\n- Other.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated line.');
    expect(nodes.length).toBeGreaterThan(1);
    const area = await clickRenderedText(nodes[nodes.length - 1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated line.') + 3));
  });

  it('puts the caret in the second repeated hard-break paragraph (#364)', async () => {
    const body = 'Repeated  \nline.\n\nRepeated  \nline.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated');
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated') + 3));
  });

  it('puts the caret in the second repeated formatted soft-break paragraph (#364)', async () => {
    const body = '**Repeated**\n**line**.\n\n**Repeated**\n**line**.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated');
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated') + 3));
  });

  it('puts the caret in a nested repeated hard-break list item (#364)', async () => {
    const body = '- Repeated  \n  line.\n\n  - Repeated  \n  line.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated');
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated') + 3));
  });

  it('maps repeated soft-break list text across source indentation (#364)', async () => {
    const body = '- Repeated\n  line.\n\n- Repeated\n  line.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated\nline.');
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 10);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('line.') + 1));
  });

  it('ignores internal-link decorations when mapping repeated list items (#364)', async () => {
    const body = '- [Repeated line.](#/library) tail.\n  - [Repeated line.](#/library) tail.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text.includes('tail.'));
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 2);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('tail.') + 1));
  });

  it('maps repeated paragraphs around inline math by source position (#364)', async () => {
    const body = 'Repeated $x$ line.\n\nRepeated $x$ line.';
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === 'Repeated ');
    expect(nodes.length).toBe(2);
    const area = await clickRenderedText(nodes[1], 3);
    await vi.waitFor(() => expect(area.selectionStart).toBe(body.lastIndexOf('Repeated') + 3));
  });

  it.each([
    ['Repeated **Repeated** tail.', 'Repeated', 3],
    ['Calcium **Cal**', 'Cal', 1],
    ['Calcium ` Cal `', 'Cal', 1],
    ['[Reference](https://example.com/Cal) **Cal**', 'Cal', 1],
  ])('maps formatted text to its own source span in %s (#364)', async (body, word, offset) => {
    setup(createNote({ title: 'Cells', body }).id, {}, 'as is');
    const nodes = renderedTextNodes((text) => text === word);
    expect(nodes).toHaveLength(1);
    const area = await clickRenderedText(nodes[0], offset);
    expect(area.selectionStart).toBe(body.lastIndexOf(word) + offset);
  });

  it('styles the source without changing it', () => {
    const body = '# Light\n\n- **Glucose**: energy\n\n```\n**not bold**\n```\n';
    setup(createNote({ title: 'Cells', body }).id);
    const copy = document.querySelector('.note-mirror')!;
    expect(copy.textContent).toBe(`${body}\n`);
    expect([...copy.querySelectorAll('.nm-bold')].map((el) => el.textContent)).toEqual(['Glucose']);
    expect(copy.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps the word count in sync with typing and autosaving', async () => {
    const note = createNote({ body: 'one two three' });
    setup(note.id);
    expect(screen.getByText('3 words')).toBeTruthy();
    const body = screen.getByLabelText('Note body');
    fireEvent.change(body, { target: { value: 'one two three four' } });
    expect(noteStore.get(note.id)?.body).toBe('one two three four');
    expect(await screen.findByText('4 words')).toBeTruthy();
    fireEvent.change(body, { target: { value: '' } });
    expect(await screen.findByText('0 words')).toBeTruthy();
  });

  it('counts whitespace-delimited words without altering whitespace or punctuation semantics', () => {
    const mixed = '\uFEFFone\u00A0two\u2028three\tfour\r\nfive\u200Bsix\u3000';
    const nearCap = mixed.repeat(Math.floor(990_000 / mixed.length));
    for (const text of ['', '\u00A0\t\r\n\uFEFF', mixed, nearCap]) {
      const trimmed = text.trim();
      expect(wordCount(text)).toBe(trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0);
    }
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

  it('formats the first empty line without duplicating the leading newline', () => {
    const note = createNote({ body: '\nThe next line.' });
    setup(note.id);
    const area = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Heading' }));
    expect(noteStore.get(note.id)?.body).toBe('# \nThe next line.');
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
    openFolderPicker();
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '' } });
    expect(noteStore.get(note.id)?.folderId).toBeNull();
  });

  it('leaves the new-folder form when an existing folder is selected instead', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Cells', body: 'x' });
    setup(note.id);
    openFolderPicker();
    const picker = screen.getByLabelText('Folder') as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: '__new_folder__' } });
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Unfinished' } });
    picker.focus();
    fireEvent.change(picker, { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    expect(picker.value).toBe(biology.id);
    expect(screen.queryByLabelText('New folder name')).toBeNull();
    expect(document.activeElement).toBe(picker);
    fireEvent.change(picker, { target: { value: '__new_folder__' } });
    expect((screen.getByLabelText('New folder name') as HTMLInputElement).value).toBe('');
    expect(folderStore.all().map((folder) => folder.name)).toEqual(['Biology']);
  });

  it('makes a set only when asked, with the text as it stands', () => {
    const onMakeSet = vi.fn();
    const note = createNote({ title: 'Cells', body: 'draft' });
    setup(note.id, { onMakeSet });
    fireEvent.change(screen.getByLabelText('Note body'), { target: { value: 'edited body' } });
    pickMore('Cells', 'Make a study set');
    expect(onMakeSet).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, body: 'edited body' }));
  });

  it('offers Update and Open when the note\'s set is still saved', () => {
    const setId = 'abcdef12';
    const note = createNote({ title: 'Cells', body: 'x' });
    noteStore.change(note.id, (n) => ({ ...n, setId }));
    const onOpenSet = vi.fn();
    const onMakeSet = vi.fn();
    setup(note.id, { sets: [{ id: setId, title: 'Cells set' }], onOpenSet, onMakeSet });
    pickMore('Cells', 'Open study set');
    expect(onOpenSet).toHaveBeenCalledWith(setId);
    pickMore('Cells', 'Update study set');
    expect(onMakeSet).toHaveBeenCalled();
  });

  it('falls back to Make a study set when the linked set is gone', () => {
    const note = createNote({ title: 'Cells', body: 'x' });
    noteStore.change(note.id, (n) => ({ ...n, setId: 'abcdef12' }));
    setup(note.id, { sets: [] });
    fireEvent.click(screen.getByRole('button', { name: 'More for Cells' }));
    expect(screen.getByRole('menuitem', { name: 'Make a study set' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Open study set' })).toBeNull();
  });

  it('shows Ask AI ways to make more only when wired', () => {
    const note = createNote({ title: 'Cells', body: 'x' });
    const onAsk = vi.fn();
    const onAskMake = vi.fn();
    setup(note.id, { onAsk, onAskMake });
    pickAsk('Ask about this note');
    pickAsk('Make something from it');
    expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ id: note.id }));
    expect(onAskMake).toHaveBeenCalledWith(expect.objectContaining({ id: note.id }));
    cleanup();
    setup(note.id);
    expect(screen.queryByRole('button', { name: /^Ask AI/ })).toBeNull();
  });

  it('exports a Markdown file', () => {
    const made = vi.fn(() => 'blob:note');
    const revoked = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL: made, revokeObjectURL: revoked });
    const note = createNote({ title: 'My Cells', body: 'text' });
    setup(note.id);
    pickMore('My Cells', 'Export .md');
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
    pickMore('Cells', 'Print');
    // Printing never fires inside the click: the lazily rendered sheet mounts first.
    expect(print).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(print).toHaveBeenCalled());
    // When the dialog opened, the real rendering — not the Suspense fallback —
    // was what the browser captured.
    expect(chatMdAtPrint).toBe(true);
    expect(document.querySelector('.print-area .print-note-plain')).toBeNull();
    expect(document.title).toBe('Cells');
    fireEvent(window, new Event('afterprint'));
  });

  it('does not print a photo note after leaving while its image is loading', async () => {
    localStorage.setItem('blanklearn:media:v1:phototest', JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA' }));
    const note = createNote({ title: 'Photo', body: '![Diagram](media:phototest)' });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
    const attached = vi.spyOn(HTMLImageElement.prototype, 'addEventListener');
    const { view } = setup(note.id, {}, 'as is');
    pickMore('Photo', 'Print');
    await vi.waitFor(() => {
      const image = document.querySelector('.print-notes-sheet img');
      expect(image).not.toBeNull();
      expect(attached.mock.calls.some(([type, , options], index) =>
        type === 'load' && attached.mock.contexts[index] === image && typeof options === 'object' && options.once
      )).toBe(true);
    });
    const image = document.querySelector('.print-notes-sheet img')!;
    expect(print).not.toHaveBeenCalled();
    view.unmount();
    await act(async () => { fireEvent.load(image); });
    expect(print).not.toHaveBeenCalled();
    complete.mockRestore();
  });

  it('prepares only one print dialog at a time and allows printing again after it closes', async () => {
    localStorage.setItem('blanklearn:media:v1:phototest', JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA' }));
    const note = createNote({ title: 'Photo', body: '![Diagram](media:phototest)' });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
    const attached = vi.spyOn(HTMLImageElement.prototype, 'addEventListener');
    setup(note.id, {}, 'as is');
    pickMore('Photo', 'Print');
    await vi.waitFor(() => {
      const image = document.querySelector('.print-notes-sheet img');
      expect(image).not.toBeNull();
      expect(attached.mock.calls.some(([type, , options], index) =>
        type === 'load' && attached.mock.contexts[index] === image && typeof options === 'object' && options.once
      )).toBe(true);
    });
    pickMore('Photo', 'Print');
    const image = document.querySelector('.print-notes-sheet img')!;
    await act(async () => { fireEvent.load(image); });
    expect(print).toHaveBeenCalledTimes(1);
    fireEvent(window, new Event('afterprint'));
    expect(document.querySelector('.print-area')).toBeNull();
    complete.mockReturnValue(true);
    pickMore('Photo', 'Print');
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(2));
    fireEvent(window, new Event('afterprint'));
    expect(document.querySelector('.print-area')).toBeNull();
  });

  it('deletes through the store first, then tells the lead', () => {
    const onDeleted = vi.fn();
    const note = createNote({ title: 'Cells', body: 'x' });
    setup(note.id, { onDeleted });
    pickMore('Cells', 'Delete note');
    expect(noteStore.get(note.id)).toBeUndefined();
    expect(onDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, title: 'Cells' }));
  });

  it('says so when the note is missing', () => {
    const onBack = vi.fn();
    setup('zzzzzzzz', { onBack });
    expect(screen.getByText('Note not found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Notes' }));
    expect(onBack).toHaveBeenCalledTimes(1);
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

  it('keeps a note in its folder when a same-named child already exists', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const note = createNote({ title: 'Cells', body: '', folderId: biology.id });
    setup(note.id);
    openFolderPicker();

    const select = screen.getByLabelText('Folder');
    fireEvent.change(select, { target: { value: '__new_folder__' } });
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: ' unit  1 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));

    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    expect(screen.getByRole('alert').textContent).toBe('There is already a folder called Unit 1 here.');
    expect(input).toHaveProperty('value', ' unit  1 ');
    expect(folderStore.all().map((folder) => folder.id)).toEqual([unit.id, biology.id]);

    fireEvent.change(input, { target: { value: 'Unit 2' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    const created = folderStore.get(noteStore.get(note.id)!.folderId!);
    expect(created).toMatchObject({ name: 'Unit 2', parentId: biology.id });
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

it('finds a cited passage at the end of a long note once the note has drawn', async () => {
  const body = `${'Plain words that fill the note.\n\n'.repeat(1500)}The cited passage stands right at the end.`;
  const note = createNote({ title: 'Long', body })!;
  sessionStorage.setItem('blanklearn:cite:v1', JSON.stringify({ noteId: note.id, quote: 'cited passage stands right at the end' }));
  setup(note.id, {}, 'as is');
  expect(document.querySelector('.note-read [aria-busy="true"]')).toBeTruthy();
  expect(await screen.findByText(/Highlighted from Ask AI/, {}, { timeout: 4000 })).toBeTruthy();
});

it('noteMarkdown keeps the indentation of a leading code block', () => {
  const note = createNote({ title: 'Code', body: '\n\n    const x = 1;\n\nText.' })!;
  expect(noteMarkdown(note)).toBe('# Code\n\n    const x = 1;\n\nText.');
  expect(noteMarkdown({ title: 'Cells', body: '\n  \u00a0ATP is energy.\n' })).toBe('# Cells\n\nATP is energy.');
  expect(noteMarkdown({ title: 'Cells', body: '    \n\nATP is energy.' })).toBe('# Cells\n\nATP is energy.');
});

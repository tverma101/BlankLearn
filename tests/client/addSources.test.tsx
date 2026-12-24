// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientStorage } from '../../src/client/clientStorage';
import AddSources from '../../src/client/components/AddSources';
import type { ToastValue } from '../../src/client/components/Toast';
import { createFolder, folderStore } from '../../src/client/folders';
import { mediaDataUrl } from '../../src/client/media';
import { createNote, notePicture, noteStore } from '../../src/client/notes';
import { chooseStudySource, useChosenStudySource } from '../../src/client/studyMix';

const file = (name: string, text: string, path?: string) => {
  const made = new File([text], name);
  return path ? Object.defineProperty(made, 'webkitRelativePath', { value: `${path}/${name}` }) : made;
};

let chosen: ReturnType<typeof useChosenStudySource> = null;
function Chosen() {
  chosen = useChosenStudySource();
  return null;
}

function setup(over: Partial<Parameters<typeof AddSources>[0]> = {}) {
  const showToast = vi.fn<(toast: ToastValue) => void>();
  const props = {
    folderId: null,
    onSaveCards: vi.fn(async () => ({ id: 'set00001', created: true })),
    onDeleteSets: vi.fn(),
    onStudy: vi.fn(),
    onAdded: vi.fn(),
    onClose: vi.fn(),
    showToast,
    ...over
  };
  const toast = (): ToastValue => showToast.mock.calls[0]![0];
  render(
    <>
      <Chosen />
      <AddSources {...props} />
    </>
  );
  return { ...props, toast };
}
const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText('Source files'), { target: { files } });
const rows = () => within(screen.getByRole('list', { name: 'Sources to add' })).getAllByRole('listitem');
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const ready = () => waitFor(() => expect(button('Add').disabled).toBe(false));

// jsdom has no image decoding or canvas encoder: paint the same bytes back as JPEG like Safari does.
let encoded = new Uint8Array();
const realCanvas = {
  create: globalThis.createImageBitmap,
  getContext: HTMLCanvasElement.prototype.getContext,
  toBlob: HTMLCanvasElement.prototype.toBlob
};
beforeEach(() => {
  clientStorage.clear();
  chooseStudySource(null);
  globalThis.createImageBitmap = (async (blob: Blob) => {
    encoded = new Uint8Array(await blob.arrayBuffer());
    return { width: 100, height: 100, close: () => undefined } as ImageBitmap;
  }) as typeof createImageBitmap;
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {}, fillRect() {}, globalCompositeOperation: 'source-over', fillStyle: '#fff' })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) {
    callback(new Blob([encoded], { type: 'image/jpeg' }));
  };
});
afterEach(() => {
  cleanup();
  if (realCanvas.create) globalThis.createImageBitmap = realCanvas.create;
  else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  HTMLCanvasElement.prototype.getContext = realCanvas.getContext;
  HTMLCanvasElement.prototype.toBlob = realCanvas.toBlob;
});

describe('Add sources', () => {
  it('reads many files at once, says what is in each, and saves nothing until asked', async () => {
    const props = setup();
    choose(file('Cells.md', '# Cells\n\nATP carries energy.'), file('terms.csv', 'Osmosis,water moving\nNADH,electron carrier'), file('song.mp3', 'x'));
    await ready();
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('3 words'),
      expect.stringContaining("isn't a file BlankLearn can read"),
      expect.stringContaining('2 cards')
    ]);
    expect(screen.getByText('1 note and 1 card set')).toBeTruthy();
    expect(noteStore.all()).toEqual([]);
    expect(props.onSaveCards).not.toHaveBeenCalled();

    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(noteStore.all().map((note) => [note.title, note.body])).toEqual([['Cells', 'ATP carries energy.']]);
    expect(props.onSaveCards).toHaveBeenCalledWith([expect.objectContaining({ term: 'Osmosis' }), expect.objectContaining({ term: 'NADH' })], 'terms', expect.any(Function));
    const placeFolder = vi.mocked(props.onSaveCards).mock.calls[0]![2];
    expect(placeFolder()).toBeNull();
    // The notes are on the page that opens, so the toast says where the set went.
    expect(props.toast().text).toBe('Added 1 note. 1 set is in Study.');
    expect(props.onAdded).toHaveBeenCalledWith(null, 'notes');

    // Undo takes back exactly what this added.
    props.toast().undo!();
    expect(noteStore.all()).toEqual([]);
    expect(props.onDeleteSets).toHaveBeenCalledWith(['set00001']);
  });

  it('shows the sets in Study when there was nothing but cards', async () => {
    const props = setup();
    choose(file('terms.csv', 'Osmosis,water moving\nNADH,electron carrier'));
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.toast().text).toBe('Added 1 card set.');
    expect(props.onAdded).toHaveBeenCalledWith(null, 'sets');
  });

  it('keeps a folder’s structure and studies all of it', async () => {
    const props = setup();
    fireEvent.change(screen.getByLabelText('Source folder'), {
      target: { files: [file('a.md', 'ATP carries energy.', 'Bio/Week 1'), file('b.md', 'NADH carries electrons.', 'Bio/Week 2'), file('pic.png', 'x', 'Bio')] }
    });
    await ready();
    expect(rows()).toHaveLength(3);
    expect(screen.getByText('2 notes and 1 photo')).toBeTruthy();
    fireEvent.click(button('Add and study'));
    await waitFor(() => expect(props.onStudy).toHaveBeenCalled());
    const folders = folderStore.all();
    const bio = folders.find((folder) => folder.name === 'Bio')!;
    expect(folders.filter((folder) => folder.parentId === bio.id).map((folder) => folder.name).sort()).toEqual(['Week 1', 'Week 2']);
    expect(chosen).toEqual({ kind: 'folder', folderId: bio.id });

    // Undo removes the new folders too.
    props.toast().undo!();
    expect(folderStore.all()).toEqual([]);
    expect(noteStore.all()).toEqual([]);
  });

  it('puts photos in the folder as pictures, spots one that is already there, and Undo takes them back', async () => {
    const bio = createFolder('Biology')!;
    const props = setup({ folderId: bio.id });
    choose(file('IMG_2041.jpg', 'mitosis'), file('IMG_2042.jpg', 'membrane'));
    await ready();
    // Nothing to study until the text is read, so adding them is the one thing offered.
    expect(screen.queryByRole('button', { name: 'Add and study' })).toBeNull();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    const [first, second] = noteStore.all();
    expect([first!.title, second!.title].sort()).toEqual(['IMG 2041', 'IMG 2042']);
    for (const note of [first!, second!]) {
      expect(note.folderId).toBe(bio.id);
      expect(mediaDataUrl(notePicture(note)!)).toMatch(/^data:image\/jpeg;base64,/);
    }
    expect(props.toast().text).toBe('Added 2 photos.');
    expect(props.onAdded).toHaveBeenCalledWith(bio.id, 'notes');

    cleanup();
    setup({ folderId: bio.id });
    // The same camera name with another picture in it is a different photo.
    choose(file('IMG_2041.jpg', 'mitosis'), file('IMG_2042.jpg', 'something else'));
    await ready();
    expect(screen.getByText('IMG_2041.jpg is already saved.')).toBeTruthy();
    expect(screen.getByText('1 photo')).toBeTruthy();

    props.toast().undo!();
    expect(noteStore.all()).toEqual([]);
    expect(folderStore.all().map((folder) => folder.name)).toEqual(['Biology']);
  });

  it('studies photos together with the notes they came with', async () => {
    const props = setup();
    choose(file('Cells.md', '# Cells\n\nATP carries energy.'), file('board.png', 'x'));
    await ready();
    fireEvent.click(button('Add and study'));
    await waitFor(() => expect(props.onStudy).toHaveBeenCalled());
    expect(chosen).toEqual({ kind: 'picks', picks: expect.arrayContaining(noteStore.all().map((note) => ({ kind: 'note', id: note.id }))) });
  });

  it('lists a folder’s pages in number order, however the browser hands them over', async () => {
    const props = setup();
    choose(file('Page 10.jpg', 'ten'), file('Page 2.jpg', 'two'), file('Page 1.jpg', 'one'));
    await ready();
    expect(rows().map((row) => row.querySelector('.add-row-name')!.textContent)).toEqual(['Page 1.jpg', 'Page 2.jpg', 'Page 10.jpg']);
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(noteStore.all().map((note) => note.title)).toEqual(['Page 1', 'Page 2', 'Page 10']);
  });

  it('takes a copied screenshot', async () => {
    setup();
    fireEvent.paste(screen.getByRole('dialog'), { clipboardData: { files: [new File(['x'], 'image.png', { type: 'image/png' })] } });
    await ready();
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining('Pasted picture.png')]);
  });

  it('adds pasted text with a title, and refuses a copy of a note already saved', async () => {
    createNote({ title: 'Cells', body: 'ATP carries energy.' });
    const props = setup();
    choose(file('Cells.md', '# Cells\n\nATP carries energy.'));
    expect(await screen.findByText('Cells.md is already saved.')).toBeTruthy();
    expect(button('Add').disabled).toBe(true);

    fireEvent.click(button('Paste text'));
    expect(button('Add this text').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Lecture 4' } });
    fireEvent.change(screen.getByLabelText('Pasted text'), { target: { value: 'Osmosis moves water.' } });
    fireEvent.click(button('Add this text'));
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(noteStore.all().map((note) => note.title).sort()).toEqual(['Cells', 'Lecture 4']);
  });

  it('knows a file again when it was saved before titles kept their #', async () => {
    createNote({ title: 'C', body: 'Typed language.' });
    setup();
    choose(file('csharp.md', '# C#\n\nTyped language.'));
    expect(await screen.findByText('csharp.md is already saved.')).toBeTruthy();
  });

  it('starts with files already dropped on the page, and a source can be taken back out', async () => {
    setup({ drop: { files: [file('one.md', 'First note.'), file('two.md', 'Second note.')], entries: [] } });
    await ready();
    expect(rows()).toHaveLength(2);
    fireEvent.click(button('Remove one.md'));
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('1 note')).toBeTruthy();
  });

  it('leaves dragged text to the paste box', () => {
    setup();
    const dropped = fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { types: ['text/plain'], files: [], items: [] } });
    expect(dropped).toBe(true); // not prevented
  });

  it('puts a nested folder’s files in that folder, never in a folder above it', async () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const props = setup({ folderId: unit.id });
    fireEvent.change(screen.getByLabelText('Source folder'), {
      target: { files: [file('a.md', 'ATP carries energy.', 'Course/Week 1')] }
    });
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(noteStore.all()[0]?.folderId).toBe(unit.id);
    expect(folderStore.all().map((folder) => folder.name).sort()).toEqual(['Biology', 'Unit 1']);
  });

  it('does not count, delete or open a set that was already saved', async () => {
    const props = setup({ onSaveCards: vi.fn(async () => ({ id: 'existing1', created: false })) });
    choose(file('terms.csv', 'Osmosis,water moving'));
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onAdded).not.toHaveBeenCalled();
    expect(props.onDeleteSets).not.toHaveBeenCalled();
    expect(props.toast().text).toBe('1 set is already saved.');
    expect(props.toast().undo).toBeUndefined();
  });

  it('makes no folders for a card set that is already saved', async () => {
    const biology = createFolder('Biology')!;
    const props = setup({ folderId: biology.id, onSaveCards: vi.fn(async () => ({ id: 'existing1', created: false })) });
    fireEvent.change(screen.getByLabelText('Source files'), {
      target: { files: [file('terms.csv', 'Osmosis,water moving', 'Course/Week 1')] }
    });
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(folderStore.all().map((folder) => folder.name)).toEqual(['Biology']);
    expect(props.toast().text).toBe('1 set is already saved.');
  });

  it('waits for a dropped folder before saving the already-ready sources', async () => {
    const props = setup();
    choose(file('terms.csv', 'Osmosis,water moving'));
    await ready();

    let deliver!: (entries: FileSystemEntry[]) => void;
    const readEntries = vi.fn()
      .mockImplementationOnce((callback) => { deliver = callback; })
      .mockImplementation((callback) => callback([]));
    const directory = { name: 'Unit 1', isDirectory: true, createReader: () => ({ readEntries }) };
    fireEvent.drop(screen.getByRole('dialog'), {
      dataTransfer: { types: ['Files'], files: [], items: [{ webkitGetAsEntry: () => directory }] }
    });
    expect(button('Add').disabled).toBe(true);
    expect(button('Add and study').disabled).toBe(true);
    expect(props.onSaveCards).not.toHaveBeenCalled();

    deliver([{ name: 'extra.md', isDirectory: false, file: (callback: (f: File) => void) => callback(file('extra.md', 'Extra notes.')) } as unknown as FileSystemEntry]);
    await ready();
    expect(rows()).toHaveLength(2);
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(noteStore.all().map((note) => note.title)).toEqual(['extra']);
  });

  it('blocks new inputs while saving so they cannot disappear with the closing dialog', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const props = setup({
      onSaveCards: vi.fn(async () => {
        await pending;
        return { id: 'set00001', created: true };
      })
    });
    choose(file('terms.csv', 'Osmosis,water moving'));
    await ready();
    fireEvent.click(button('Add'));
    try {
      expect(button('Choose files').disabled).toBe(true);
      expect(button('Choose a folder').disabled).toBe(true);
      expect(button('Paste text').disabled).toBe(true);
      fireEvent.paste(screen.getByRole('dialog'), { clipboardData: { files: [file('late.md', 'A second note.')] } });
      expect(rows()).toHaveLength(1);
    } finally {
      finish();
    }
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
  });

  it('rolls back a failed save and lets the learner try again', async () => {
    const props = setup({
      onSaveCards: vi.fn(async () => {
        throw new Error('no space');
      })
    });
    choose(file('terms.csv', 'Osmosis,water moving'), file('Cells.md', '# Cells\n\nATP carries energy.'));
    await ready();
    fireEvent.click(button('Add'));
    await waitFor(() => expect(props.toast().text).toBe("Couldn't add those sources. Nothing was added."));
    expect(noteStore.all()).toEqual([]);
    expect(folderStore.all()).toEqual([]);
    expect(props.onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(button('Add').disabled).toBe(false));
  });

  it('reports a card set that could not be saved and does not navigate', async () => {
    const props = setup({ onSaveCards: vi.fn(async () => null) });
    choose(file('terms.csv', 'Osmosis,water moving'));
    await ready();
    fireEvent.click(button('Add and study'));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onStudy).not.toHaveBeenCalled();
    expect(props.onAdded).not.toHaveBeenCalled();
    expect(props.toast().text).toBe("Nothing was added. 1 set couldn't be saved.");
  });

  it('closes on Escape and keeps Tab inside', () => {
    const props = setup();
    const dialog = screen.getByRole('dialog', { name: 'Add sources' });
    expect(document.activeElement).toBe(button('Choose files'));
    button('Paste text').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalled();
  });
});

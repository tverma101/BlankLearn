// @vitest-environment jsdom
/** Photos and scans in the library: what they count as, reading their text, and handing the pictures to Ask AI. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_PICTURES } from '../../src/client/ai/agent';
import type { AskRequest } from '../../src/client/components/Assistant';
import Assistant from '../../src/client/components/Assistant';
import LibraryPage from '../../src/client/components/LibraryPage';
import ShareLink from '../../src/client/components/ShareLink';
import NotePage from '../../src/client/components/NotePage';
import ReadPhotos from '../../src/client/components/ReadPhotos';
import type { ToastValue } from '../../src/client/components/Toast';
import { newConnection, pickModel, type AiConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import { photoReader, readPhotoText } from '../../src/client/ai/photoText';
import { runTool, type ToolContext } from '../../src/client/ai/tools';
import { clientStorage } from '../../src/client/clientStorage';
import { createFolder, folderStore } from '../../src/client/folders';
import { storePicture } from '../../src/client/media';
import { createNote, createNotes, isPhotoOnly, notePicture, notePreview, noteStore, noteWords, type Note } from '../../src/client/notes';
import { mixItems, unreadPhotos } from '../../src/client/studyMix';

const picture = async (text: string) => (await storePicture(new Blob([text], { type: 'image/webp' }), text)).markdown;
const photo = async (title: string, folderId: string | null = null, pages = 1): Promise<Note> =>
  createNote({ title, folderId, body: (await Promise.all(Array.from({ length: pages }, (_, i) => picture(`${title} ${i + 1}`)))).join('\n\n') });
const b64 = (text: string) => btoa(text);

function aiWith(...models: string[]): AiSettings {
  setApiKey('openai', 'sk-test-1234567890abcdef');
  const conn = models.reduce<AiConnection>((c, model) => pickModel(c, model), { ...newConnection('openai', []), picked: [] });
  return { connections: [conn], active: { connectionId: conn.id, model: models[0]! } };
}
const NO_AI: AiSettings = { connections: [], active: null };
/** One fetch per request: the reply, and what was sent. */
function installAi(reply: (body: any) => string | Response) {
  const sent: any[] = [];
  const fetchImpl = vi.fn(async (_: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    const out = reply(body);
    return typeof out === 'string'
      ? new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: out } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200 })
      : out;
  });
  vi.stubGlobal('fetch', fetchImpl);
  return sent;
}
const imagesIn = (body: any): string[] => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).flatMap((part: any) => (part.type === 'image_url' ? [part.image_url.url.split(',')[1]] : []));

beforeEach(() => {
  clientStorage.clear();
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await forgetAllKeys();
});

describe('a photo in the library', () => {
  it('counts as a photo until someone gives it words', async () => {
    const board = await photo('Board');
    expect(notePicture(board)).toMatch(/^[a-z0-9]+$/);
    expect(isPhotoOnly(board)).toBe(true);
    expect(notePreview(board)).toBe('');
    const read = { ...board, body: `${board.body}\n\n**ATP** carries energy.` };
    expect(isPhotoOnly(read)).toBe(false);
    expect(noteWords(read)).toBe('**ATP** carries energy.');
    expect(notePicture({ body: `Words first.\n\n${board.body}` })).toBeNull();
    expect(isPhotoOnly({ body: '' })).toBe(false);
  });

  it('is left out of what is studied, and listed as waiting for its text', async () => {
    const bio = createFolder('Biology')!;
    const lab = createFolder('Lab', bio.id)!;
    const board = await photo('Board', lab.id);
    const cells = createNote({ title: 'Cells', body: 'ATP carries energy.', folderId: bio.id });
    const source = { kind: 'folder' as const, folderId: bio.id };
    const all = noteStore.all();
    expect(mixItems({ kind: 'picks', picks: all.map((n) => ({ kind: 'note', id: n.id })) }, all, [], folderStore.all()).notes.map((n) => n.id)).toEqual([cells.id]);
    expect(unreadPhotos({ kind: 'item', choice: { kind: 'note', id: board.id } }, all, folderStore.all()).map((n) => n.id)).toEqual([board.id]);
    expect(unreadPhotos({ kind: 'item', choice: { kind: 'note', id: cells.id } }, all, folderStore.all())).toEqual([]);
    expect(mixItems(source, all, [], folderStore.all()).notes.map((n) => n.id)).toEqual([cells.id]);
  });
});

describe('reading the text out', () => {
  it('uses the model in use when it sees pictures, else another picked one, else none', () => {
    expect(photoReader(aiWith('gpt-4.1-mini'))?.model).toBe('gpt-4.1-mini');
    expect(photoReader(aiWith('gpt-3.5-turbo', 'gpt-4.1-mini'))?.model).toBe('gpt-4.1-mini');
    expect(photoReader(aiWith('gpt-3.5-turbo'))).toBeNull();
    expect(photoReader(NO_AI)).toBeNull();
  });

  it('does not pick an own-endpoint model before its address is set', () => {
    const conn = { ...newConnection('custom', []), baseUrl: '', picked: ['llava'], defaultModel: 'llava' };
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'llava' } };
    expect(photoReader(ai)).toBeNull();
  });

  it('sends a long scan a few pages at a time, in order, and joins the pages', async () => {
    const scan = await photo('Scan', null, 6);
    const sent = installAi((body) => `\`\`\`markdown\npages ${imagesIn(body).map(atob).join(', ')}\n\`\`\``);
    const text = await readPhotoText(photoReader(aiWith('gpt-4.1-mini'))!, scan.body, new AbortController().signal);
    expect(sent).toHaveLength(2);
    expect(text).toBe('pages Scan 1, Scan 2, Scan 3, Scan 4\n\npages Scan 5, Scan 6');
  });

  it('writes the text under each picture, and Undo takes back only what was not edited since', async () => {
    const notes = [await photo('Mitosis'), await photo('Membrane')];
    const sent = installAi((body) => `Text of ${atob(imagesIn(body)[0]!)}`);
    const showToast = vi.fn<(toast: ToastValue) => void>();
    render(<ReadPhotos notes={notes} ai={aiWith('gpt-4.1-mini')} onSetUpAi={vi.fn()} showToast={showToast} />);
    expect(screen.getByText('OpenAI will type out the words in these 2 photos, so you can study them.')).toBeTruthy();
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Turn into text' }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    for (const note of notes) expect(noteStore.get(note.id)!.body).toBe(`${note.body}\n\nText of ${note.title} 1`);

    noteStore.change(notes[0]!.id, (n) => ({ ...n, body: `${n.body} corrected` }));
    act(() => showToast.mock.calls[0]![0].undo!());
    expect(noteStore.get(notes[0]!.id)!.body).toContain('corrected');
    expect(noteStore.get(notes[1]!.id)!.body).toBe(notes[1]!.body);
  });

  it('keeps a batch in page order in Notes, whichever page is read first', async () => {
    const bio = createFolder('Biology')!;
    const pages = ['Page 2', 'Page 10', 'Page 1'];
    const bodies = await Promise.all(pages.map(picture));
    const notes = createNotes(pages.map((title, i) => ({ title, body: bodies[i]!, folderId: bio.id })));
    let clock = Date.now() + 1_000;
    const tick = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1_000));
    try {
      installAi(() => 'Read.');
      const showToast = vi.fn();
      const view = render(<ReadPhotos notes={notes} ai={aiWith('gpt-4.1-mini')} onSetUpAi={vi.fn()} showToast={showToast} />);
      fireEvent.click(screen.getByRole('button', { name: 'Turn into text' }));
      await waitFor(() => expect(showToast).toHaveBeenCalled());
      view.unmount();
    } finally {
      tick.mockRestore();
    }
    const noop = vi.fn();
    render(
      <LibraryPage place="notes" onOpenSets={noop} onGoStudy={noop} folderId={bio.id} sets={[]} day={20_000} onOpenFolder={noop} onOpenSet={noop} onStudySet={noop} onStudyFolder={noop} onOpenNote={noop} onOpenQuiz={noop} onOpenDeck={noop} onNewNote={noop} onNewSet={noop} onAddSources={noop} onAskAi={noop} onTrySample={noop} onMoveSets={noop} onDeleteSets={noop} onMergeSets={noop} onExportSets={noop} onImportSet={noop} onRestoreSet={noop} importOpen={false} onImportOpen={noop} showToast={noop} />
    );
    expect([...document.querySelectorAll('.note-card-title')].map((title) => title.textContent)).toEqual(['Page 1', 'Page 2', 'Page 10']);
  });

  it('leaves a photo alone when the learner wrote on it meanwhile, and says why a read failed', async () => {
    const board = await photo('Board');
    installAi(() => {
      noteStore.change(board.id, (n) => ({ ...n, body: `${n.body}\n\nMy own words.` }));
      return 'Text from AI';
    });
    const showToast = vi.fn();
    const view = render(<ReadPhotos notes={[board]} ai={aiWith('gpt-4.1-mini')} onSetUpAi={vi.fn()} showToast={showToast} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn into text' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn into text' })).toBeTruthy());
    expect(noteStore.get(board.id)!.body).toContain('My own words.');
    expect(noteStore.get(board.id)!.body).not.toContain('Text from AI');
    expect(showToast).not.toHaveBeenCalled();
    view.unmount();

    installAi(() => new Response(JSON.stringify({ error: { message: 'Bad key' } }), { status: 401 }));
    render(<ReadPhotos notes={[await photo('Two')]} ai={aiWith('gpt-4.1-mini')} onSetUpAi={vi.fn()} showToast={showToast} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn into text' }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/key/i);
  });

  it('does not write a transcript under a different photo saved during the request', async () => {
    const board = await photo('Board');
    const replacement = await picture('Replacement');
    installAi(() => {
      noteStore.change(board.id, (n) => ({ ...n, body: replacement }));
      return 'Text from the previous photo';
    });
    const showToast = vi.fn();
    render(<ReadPhotos notes={[board]} ai={aiWith('gpt-4.1-mini')} onSetUpAi={vi.fn()} showToast={showToast} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn into text' }));
    await screen.findByRole('button', { name: 'Turn into text' });
    expect(noteStore.get(board.id)!.body).toBe(replacement);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('points to Settings when no model can see pictures, from the photo’s own page', async () => {
    const board = await photo('Board');
    const onSetUpAi = vi.fn();
    render(<NotePage noteId={board.id} sets={[]} onBack={vi.fn()} onMakeSet={vi.fn()} onOpenSet={vi.fn()} onDeleted={vi.fn()} onStudy={vi.fn()} showToast={vi.fn()} ai={NO_AI} onSetUpAi={onSetUpAi} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up AI' }));
    expect(onSetUpAi).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Study' })).toBeNull();
    expect(document.querySelector('.note-words')!.textContent).toBe('Photo');
  });

  it('has nothing to write in until text is asked for, and keeps the photo above it', async () => {
    const board = await photo('Board');
    render(<NotePage noteId={board.id} sets={[]} onBack={vi.fn()} onMakeSet={vi.fn()} onOpenSet={vi.fn()} onDeleted={vi.fn()} showToast={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Write' })).toBeNull();
    fireEvent.click(document.querySelector('.note-read')!);
    expect(document.querySelector('.note-page textarea')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'More for Board' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add text' }));
    const area = document.querySelector<HTMLTextAreaElement>('.note-page textarea')!;
    // Opening the editor alone changes nothing.
    expect(noteStore.get(board.id)!.body).toBe(board.body);
    fireEvent.change(area, { target: { value: `${area.value}Four phases.` } });
    expect(noteStore.get(board.id)!.body).toBe(`${board.body}\n\nFour phases.`);
    expect(screen.getByRole('button', { name: 'Write' })).toBeTruthy();
  });

  it('offers no share link for a photo alone, and says so on the button when pictures stay behind', async () => {
    const board = await photo('Board');
    const view = render(<ShareLink item={{ kind: 'note', title: 'Board', body: board.body }} onClose={vi.fn()} />);
    expect(screen.queryByRole('textbox', { name: 'Share link' })).toBeNull();
    expect(view.container.textContent).toMatch(/can’t carry pictures/);
    view.rerender(<ShareLink item={{ kind: 'note', title: 'Board', body: `${board.body}\n\nFour phases.` }} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Copy link without pictures' })).toBeTruthy();
    view.rerender(<ShareLink item={{ kind: 'note', title: 'Board', body: 'Four phases.' }} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });
});

describe('photos as a source for Ask AI', () => {
  const context = (seesPictures: boolean): ToolContext =>
    ({ notes: () => noteStore.all(), folders: () => folderStore.all(), sets: () => [], quizzes: () => [], seesPictures }) as unknown as ToolContext;

  it('lists one folder with its photos, and opens a scan ten pages at a time', async () => {
    const bio = createFolder('Biology')!;
    const scan = await photo('Scan', bio.id, 12);
    createNote({ title: 'Elsewhere', body: 'Not in the folder.' });
    expect(await runTool('list_library', { folderId: bio.id }, context(true))).toMatchObject({
      folders: [{ id: bio.id }],
      notes: [{ id: scan.id, title: 'Scan', pictures: 12 }]
    });
    const first = (await runTool('read_note', { noteId: scan.id }, context(true))) as any;
    expect(first).toMatchObject({ pictures: 12, picturesShown: '1 to 10' });
    expect(first[TOOL_PICTURES].map((p: { data: string }) => p.data)).toEqual(Array.from({ length: 10 }, (_, i) => b64(`Scan ${i + 1}`)));
    const rest = (await runTool('read_note', { noteId: scan.id, fromPicture: 11 }, context(true))) as any;
    expect(rest.picturesShown).toBe('11 to 12');
  });

  it('tells a model that cannot see pictures to say so', async () => {
    const board = await photo('Board');
    const out = (await runTool('read_note', { noteId: board.id }, context(false))) as any;
    expect(out.picturesShown).toMatch(/cannot see pictures/);
    expect(out[TOOL_PICTURES]).toEqual([]);
    expect(await runTool('create_set_from_note', { noteId: board.id }, context(true))).toMatchObject({ error: expect.stringMatching(/only a picture/) });
  });

  const open = (ai: AiSettings, request: AskRequest) =>
    render(
      <Assistant sets={[]} layout="page" contextSetId={null} ai={ai} onAiChange={vi.fn()} onManage={vi.fn()} onPrivacy={vi.fn()} onCreateSet={vi.fn()} onAddCards={vi.fn()} onClose={vi.fn()} request={request} confirmSaves={false} />
    );

  it('sends the picture of an attached photo', async () => {
    const board = await photo('Board');
    const sent = installAi(() => 'It shows mitosis.');
    open(aiWith('gpt-4.1-mini'), { id: 1, text: 'Explain this.', setId: null, noteId: board.id });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send' })));
    expect(await screen.findByText('It shows mitosis.')).toBeTruthy();
    expect(imagesIn(sent[0])).toEqual([b64('Board 1')]);
  });

  it('sends nothing on its own when the model cannot see an attached photo, and says why', async () => {
    const board = await photo('Board');
    const sent = installAi(() => 'Should not be asked.');
    open(aiWith('gpt-3.5-turbo'), { id: 2, text: 'Quiz me.', setId: null, noteId: board.id, auto: true });
    expect((await screen.findByRole('alert')).textContent).toMatch(/picture|image|photo/i);
    expect(sent).toHaveLength(0);
  });
});

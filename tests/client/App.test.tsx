// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { clearSavedSession, loadSession, saveSession } from '../../src/client/storage';
import { loadRecent, RECENT_KEY, recentIdFor, saveRecent, upsertRecent } from '../../src/client/recent';
import { deckStore, parseDeck } from '../../src/client/decks';
import { createQuiz, quizStore } from '../../src/client/quizzes';
import { createFolder, folderStore } from '../../src/client/folders';
import { createNote, noteMarkdown, noteStore } from '../../src/client/notes';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import * as storage from '../../src/client/clientStorage';
import { persist, resetSaveHealth } from '../../src/client/saveHealth';
import type { GenerateResponse } from '../../src/core/types';
import { goToMode, goToSet, goToSets, onCards, pickMore } from './studyPage';
import { openSettings } from './playing';
import { GENERATION_INPUT, makeGenerateResponse, makeGradeResponse } from './fixtures';
import { buildBackup, notesFromCards } from '../../src/client/cardIO';

type RecordedCall = { url: string; method: string; body: any };

function fakeResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  } as Response;
}

const EXPECTED: Record<string, string> = { BL000001: 'mitochondria', BL000002: 'glucose' };

function installFetch(
  options: { failGenerate?: boolean; failGenerateTimes?: number; failGenerateCalls?: number[]; failGradeTimes?: number; generateResponse?: GenerateResponse } = {}
) {
  const calls: RecordedCall[] = [];
  let failedGrades = 0;
  let failedGenerates = 0;
  let generateCalls = 0;
  const fetchMock = vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url === '/api/health') return fakeResponse({ status: 'ok', algorithmVersion: 'test' });
    if (url === '/api/generate') {
      generateCalls += 1;
      if (options.failGenerateCalls?.includes(generateCalls)) {
        return fakeResponse(
          { type: 'about:blank', title: 'Service unavailable', status: 503, code: 'SERVICE_UNAVAILABLE', detail: 'Generation is temporarily unavailable.' },
          503
        );
      }
      if (options.failGenerateTimes && failedGenerates < options.failGenerateTimes) {
        failedGenerates += 1;
        return fakeResponse(
          { type: 'about:blank', title: 'Service unavailable', status: 503, code: 'SERVICE_UNAVAILABLE', detail: 'Generation is temporarily unavailable.' },
          503
        );
      }
      if (options.failGenerate) {
        return fakeResponse(
          { type: 'about:blank', title: 'Validation failed', status: 400, code: 'VALIDATION_ERROR', detail: 'Too little text to blank safely.' },
          400
        );
      }
      return fakeResponse(options.generateResponse ?? makeGenerateResponse());
    }
    if (url === '/api/grade') {
      if (options.failGradeTimes && failedGrades < options.failGradeTimes) {
        failedGrades += 1;
        return fakeResponse(
          { type: 'about:blank', title: 'Grading failed', status: 422, code: 'GRADING_FAILED', detail: 'Grading is temporarily unavailable.' },
          422
        );
      }
      const results = (body.answers as Array<{ blankId: string; value: string }>).map((answer) => {
        const expected = EXPECTED[answer.blankId] ?? '';
        const submitted = answer.value.trim();
        const status = !submitted ? 'unanswered' : submitted.toLowerCase() === expected ? 'correct' : 'incorrect';
        return {
          blankId: answer.blankId,
          status,
          submitted: submitted || null,
          normalizedSubmitted: submitted.toLowerCase() || null,
          expected,
          normalizedExpected: expected,
          matchedAlias: null
        };
      });
      const correct = results.filter((r) => r.status === 'correct').length;
      return fakeResponse({
        exerciseId: body.exerciseId,
        score: {
          correct,
          incorrect: results.filter((r) => r.status === 'incorrect').length,
          unanswered: results.filter((r) => r.status === 'unanswered').length,
          total: results.length,
          ratio: results.length ? correct / results.length : 0
        },
        results,
        warnings: []
      });
    }
    return fakeResponse({ title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

type PendingRequest = { body: any; resolve: (response: Response) => void };

function installControlledFetch() {
  const pending = { generate: [] as PendingRequest[], grade: [] as PendingRequest[] };
  const fetchMock = vi.fn((input: unknown, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (url === '/api/health') {
      return Promise.resolve(fakeResponse({ status: 'ok', algorithmVersion: 'test' }));
    }
    if (url === '/api/generate') {
      return new Promise<Response>((resolve) => {
        pending.generate.push({ body, resolve });
      });
    }
    if (url === '/api/grade') {
      return new Promise<Response>((resolve) => {
        pending.grade.push({ body, resolve });
      });
    }
    return Promise.resolve(fakeResponse({ title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { pending, fetchMock };
}

function seedExerciseSession() {
  saveSession({
    sourceMarkdown: GENERATION_INPUT.sourceMarkdown,
    difficulty: 70,
    generationInput: GENERATION_INPUT,
    exercise: makeGenerateResponse(),
    answers: { BL000001: 'mitochondria', BL000002: '' },
    answersBySet: {},
    draftMarkdown: '',
    grade: null,
    retryBlankIds: []
  });
}

async function resolvePending(request: PendingRequest | undefined, response: Response) {
  await act(async () => {
    request?.resolve(response);
    await Promise.resolve();
  });
}

/** Type notes on Home and go on to the new set's blanks. */
async function startFromDraft() {
  fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
  await openBlanks();
}

/** A new set opens on its home; go on to its blanks. */
async function openBlanks() {
  await goToMode('Fill in blanks');
}

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
  // Screens live in the address (#/library, #/set/…); start every test at the first screen.
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

/** The sample's facts as the learner's own notes: the sample itself is only a trial and is never saved. */
const OWN_NOTES = `${SAMPLE_MARKDOWN}\n\nMy own line.`;
const createOwnSet = () => {
  fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: OWN_NOTES } });
  fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
};

/** Home, from any screen: a study mode fills the window, so its back arrow comes first. */
function goHome() {
  const back = screen.queryByRole('button', { name: /^Back to / });
  if (back) fireEvent.click(back);
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
}

/** Runs an action by name from Search. */
async function runCommand(label: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.change(await screen.findByRole('combobox', { name: /^Go to/ }), { target: { value: label } });
  fireEvent.click(screen.getByRole('option', { name: label }));
}

/** An item on Home, on the Continue sheet or among the Recent tiles; undefined when Home does not show it. */
const homeItem = (title: RegExp) =>
  [...document.querySelectorAll<HTMLElement>('.home-go-title, .home-tile')].find((el) => title.test(el.textContent ?? ''));

describe('BlankLearn App flow', () => {
  it.each(['![Lecture](media:abcdef)', '   '])('opens Study from Today when the newest note has no text (%s)', async (body) => {
    installFetch();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: GENERATION_INPUT.sourceMarkdown, difficulty: 70, blankCount: 2 }, 1));
    createNote({ title: 'Lecture note', body });
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Continue: Lecture note' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('region', { name: 'Today' })).getByRole('button', { name: 'Keep learning' }));
    await waitFor(() => expect(window.location.hash).toBe('#/study'));
    expect(await screen.findByRole('heading', { name: /^Study$/ })).toBeTruthy();
    expect(document.querySelector('.study-source-name')?.textContent).toBe('Cells');
  });

  it('Search lists what was used last and the folders before typing, without the item already open', async () => {
    installFetch();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.', difficulty: 45, blankCount: 2 }, Date.now()));
    createFolder('Biology');
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const options = async () => within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
    expect(await options()).toEqual(['CellsSet', 'Biology', 'New note', 'Add sources']);
    fireEvent.click(screen.getByRole('option', { name: /^Cells/ }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/set\/[a-z0-9]{6,24}$/));
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await options()).toEqual(['Biology', 'New note', 'Add sources']);
    // Typing searches everything, as before.
    fireEvent.change(screen.getByRole('combobox', { name: /^Go to/ }), { target: { value: 'progress' } });
    fireEvent.click(screen.getByRole('option', { name: /^Progress/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard'));
  });

  it('skip link moves focus to the main panel without leaving the current route', async () => {
    installFetch();
    render(<App />);
    const hashBefore = window.location.hash;
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(window.location.hash).toBe(hashBefore);
    expect(document.activeElement).toBe(document.getElementById('document-panel'));
    // Still on the same first screen, not routed home by the fragment.
    expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
  });

  it('does not autofocus the notes box on first load, so the skip link stays the first stop', async () => {
    installFetch();
    render(<App />);
    expect(screen.getByLabelText('Your notes')).not.toBe(document.activeElement);
    expect(document.activeElement).toBe(document.body);
  });

  it('moves focus to the main panel when a mode card opens a mode', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await goToMode('Fill in blanks');
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById('document-panel'));
  });

  it('moves focus to the main panel when Search starts a note', async () => {
    installFetch();
    render(<App />);
    await runCommand('New note');
    await waitFor(() => expect(screen.getByLabelText('Note title')).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('document-panel')));
  });

  it('removes a hand-started quiz left blank when its editor is left (#360)', async () => {
    installFetch();
    render(<App />);
    await runCommand('New quiz');
    expect(await screen.findByRole('heading', { name: 'Edit questions' })).toBeTruthy();
    const quizId = quizStore.all()[0]?.id;
    expect(quizId).toBeTruthy();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Study' }));
    await screen.findByRole('heading', { level: 1, name: 'Study' });
    expect(quizStore.get(quizId!)).toBeUndefined();
  });

  it('keeps a hand-started quiz with typed questions when leaving and returning to it', async () => {
    installFetch();
    render(<App />);
    await runCommand('New quiz');
    expect(await screen.findByRole('heading', { name: 'Edit questions' })).toBeTruthy();
    const quizId = quizStore.all()[0]?.id;
    expect(quizId).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Which gas do plants take in?' } });
    fireEvent.change(screen.getByLabelText('Choice 1 for question 1'), { target: { value: 'Carbon dioxide' } });
    fireEvent.change(screen.getByLabelText('Choice 2 for question 1'), { target: { value: 'Helium' } });

    await goToSets();
    expect(quizStore.get(quizId!)).toBeTruthy();

    fireEvent.click(within(screen.getByRole('region', { name: 'Sets and quizzes' })).getByRole('button', { name: /^Untitled quiz/ }));
    expect(await screen.findByLabelText('Prompt for question 1')).toHaveProperty('value', 'Which gas do plants take in?');
    expect(screen.getByLabelText('Choice 1 for question 1')).toHaveProperty('value', 'Carbon dioxide');
    expect(screen.getByLabelText('Choice 2 for question 1')).toHaveProperty('value', 'Helium');
  });

  it('removes the pristine hand-started quiz when a recovered draft is cancelled (#360)', async () => {
    installFetch();
    render(<App />);
    await runCommand('New quiz');
    expect(await screen.findByRole('heading', { name: 'Edit questions' })).toBeTruthy();
    const quizId = quizStore.all()[0]?.id;
    expect(quizId).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Which gas do plants take in?' } });
    fireEvent.change(screen.getByLabelText('Choice 1 for question 1'), { target: { value: 'Carbon dioxide' } });
    fireEvent.change(screen.getByLabelText('Choice 2 for question 1'), { target: { value: 'Helium' } });

    fireEvent.click(within(await goToSets()).getByRole('button', { name: /^Untitled quiz/ }));
    expect((await screen.findByLabelText('Prompt for question 1'))).toHaveProperty('value', 'Which gas do plants take in?');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(quizStore.get(quizId!)).toBeUndefined());
  });

  it('caps a giant paste into the home notes box instead of holding it all', async () => {
    installFetch();
    render(<App />);
    const area = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'word '.repeat(60_000) } });
    expect(area.value.length).toBe(150_000);
    expect(screen.getByText(/That paste was cut at 150,000 characters/)).toBeTruthy();
  });

  it('can create a set after correcting a draft that exceeded the byte limit', async () => {
    const { calls } = installFetch();
    render(<App />);
    const draft = screen.getByLabelText('Your notes');
    fireEvent.change(draft, { target: { value: 'café '.repeat(20_000) } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));

    expect(await screen.findByText(/Those notes are over 100 KB/)).toBeTruthy();
    expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    await startFromDraft();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(1);
  });

  it('runs paste → difficulty → generate → type → check → retry incorrect → perfect score', async () => {
    const { calls } = installFetch();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'BlankLearn' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();

    // No disabled buttons on the first screen.
    expect(screen.getAllByRole('button').filter((b) => (b as HTMLButtonElement).disabled)).toHaveLength(0);
    expect(screen.queryByText('Blank density')).toBeNull();
    // Nothing to configure before there are blanks.
    expect(screen.queryByRole('radiogroup', { name: 'Difficulty' })).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Main' }).textContent).toBe('StudyNotesProgressAsk AI');
    // With no history there is no "pick up" list, only the sample bar.
    expect(screen.queryByRole('heading', { name: 'Recent' })).toBeNull();

    const sourceText = SAMPLE_MARKDOWN;

    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    await screen.findByLabelText('Blank 1');
    openSettings();
    expect((screen.getByRole('radio', { name: 'Demanding' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Expert' }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Expert' }) as HTMLInputElement).checked).toBe(true));
    const blank1 = (await screen.findByLabelText('Blank 1')) as HTMLInputElement;
    const blank2 = (await screen.findByLabelText('Blank 2')) as HTMLInputElement;

    expect(calls.filter((c) => c.url === '/api/generate').map((c) => c.body)).toEqual([
      { sourceMarkdown: sourceText, difficulty: 45 },
      { sourceMarkdown: sourceText, difficulty: 90 }
    ]);
    expect(document.querySelector('.cloze-document')?.textContent).not.toContain('⟦BL');
    expect(screen.queryByLabelText('Your notes')).toBeNull();
    // A study mode has the window to itself.
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    // The sample is only being tried out: it is not saved as one of the learner's own sets.
    expect(loadRecent()).toEqual([]);

    fireEvent.change(blank1, { target: { value: 'mitochondria' } });
    fireEvent.change(blank2, { target: { value: 'oxygen' } });
    expect(document.querySelector('.play-count')?.textContent).toContain('2 of 2');

    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);

    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();
    const gradedBlank1 = screen.getByLabelText('Blank 1, correct') as HTMLInputElement;
    const gradedBlank2 = screen.getByLabelText('Blank 2, incorrect') as HTMLInputElement;
    expect(gradedBlank1.disabled).toBe(false);
    expect(gradedBlank1.readOnly).toBe(true);
    expect(gradedBlank2.disabled).toBe(false);
    expect(gradedBlank2.readOnly).toBe(false);
    expect(gradedBlank2.getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-blank-id="BL000002"] .blank-expected')?.textContent).toContain('glucose');

    gradedBlank1.focus();
    expect(document.activeElement).toBe(gradedBlank1);
    gradedBlank2.focus();
    fireEvent.keyDown(gradedBlank2, { key: 'Enter' });
    expect(document.activeElement).toBe(gradedBlank2);

    const gradeCall = calls.find((c) => c.url === '/api/grade');
    expect(gradeCall?.body.generationInput).toEqual({ sourceMarkdown: sourceText, difficulty: 90 });
    expect(gradeCall?.body.exerciseId).toBe('exercise-test-1');
    expect(gradeCall?.body.answers).toEqual([
      { blankId: 'BL000001', value: 'mitochondria' },
      { blankId: 'BL000002', value: 'oxygen' }
    ]);

    // No word bank: the expected answer shows beside the missed blank instead.
    expect(screen.queryByRole('region', { name: /word bank/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Go to blank/ })).toBeNull();
    expect(screen.queryByText(/12 characters/)).toBeNull();
    expect(screen.queryByText(/7 characters/)).toBeNull();

    // Persistence runs in an effect after the graded render; wait for it
    // rather than reading storage in the same tick as the heading.
    await waitFor(() => {
      const saved = loadSession();
      expect(saved?.exercise?.exerciseId).toBe('exercise-test-1');
      expect(saved?.generationInput).toEqual({ sourceMarkdown: sourceText, difficulty: 90 });
      expect(saved?.grade?.score.correct).toBe(1);
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Retry \d+ missed/ })[0]);
    await waitFor(() => {
      const retryBlank = screen.getByLabelText('Blank 2') as HTMLInputElement;
      expect(retryBlank.value).toBe('');
      expect(retryBlank.readOnly).toBe(false);
    });
    expect((screen.getByLabelText('Blank 1, correct') as HTMLInputElement).value).toBe('mitochondria');
    expect(screen.getByText(/Type the missed ones again/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check again' })[0]);
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Anki cloze' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('{{c1::mitochondria}}');
    expect(writeText.mock.calls[0][0]).toContain('{{c2::glucose}}');

    // Notes are edited on the set's own page; the blanks then say they're out of date.
    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(editingTextarea, { target: { value: `${editingTextarea.value}\nExtra line.` } });
    expect(screen.getByRole('button', { name: 'Save notes' })).toBeTruthy();
    await goToMode('Fill in blanks');
    expect(screen.getByText(/Your notes changed/)).toBeTruthy();
  });

  it('changing difficulty does not erase notes edited but not saved yet (#276)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    const edited = `${editingTextarea.value}\nUnsaved draft.`;
    fireEvent.change(editingTextarea, { target: { value: edited } });
    await goToMode('Fill in blanks');

    openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Expert' }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Expert' }) as HTMLInputElement).checked).toBe(true));
    expect(loadSession()?.sourceMarkdown).toBe(edited);

    await goToSet();
    await pickMore('Edit notes');
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe(edited);
  });

  it('Anki export before checking explains itself instead of writing placeholders (#197)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Anki cloze' }));
    expect(await screen.findByText(/Check your answers first/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download .txt' }));
    expect(screen.getAllByText(/Check your answers first/)).toHaveLength(1);
    expect(screen.queryByText(/Downloaded blanklearn-anki/)).toBeNull();
  });

  it('counts only newly submitted answers toward attempts and review (#201)', async () => {
    installFetch();
    render(<App />);
    createOwnSet();
    await openBlanks();
    const progress = () => loadProgress(loadRecent().find((r) => r.sourceMarkdown === OWN_NOTES)!.id);

    // One correct answer and one blank left empty: only the filled blank counts.
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check answers' }));
    await waitFor(() => expect(progress().attempts).toHaveLength(1));
    expect(progress().attempts[0]).toMatchObject({ mode: 'notes', correct: 1, total: 1, missed: [] });

    // The same answers would get the same mark, so what is offered is trying the missed one.
    await screen.findByRole('heading', { name: '1 of 2 correct' });
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();

    // Filling the blank and checking counts just that new answer; the full score still shows.
    fireEvent.click(screen.getAllByRole('button', { name: /Retry \d+ missed/ })[0]);
    await waitFor(() => expect((screen.getByLabelText('Blank 2') as HTMLInputElement).value).toBe(''));
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(progress().attempts).toHaveLength(2));
    expect(progress().attempts[1]).toMatchObject({ mode: 'notes', correct: 1, total: 1, missed: [] });
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();
  });

  it('distinguishes same-named folders and creates palette items inside the open folder', async () => {
    installFetch();
    const biology = createFolder('Biology')!;
    const child = createFolder('Unit 1', biology.id)!;
    createFolder('Unit 1');
    const putLegacy = (id: string, name: string, parentId: string) =>
      folderStore.put({ id, name, parentId, color: 'cobalt', createdAt: 1, updatedAt: 1 });
    putLegacy('legacy03', 'Legacy third level', child.id);
    putLegacy('legacy04', 'Archived deep folder', 'legacy03');
    render(<App />);
    const search = async (query: string) => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      const input = await screen.findByRole('combobox', { name: 'Go to a screen, set or action' });
      fireEvent.change(input, { target: { value: query } });
      return input;
    };
    await search('Archived deep folder');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Go to' })).getByRole('option', { name: 'Archived deep folder' }));
    await waitFor(() => expect(location.hash).toBe('#/folder/legacy04'));

    const openChild = async () => {
      await search('Unit 1');
      const palette = within(screen.getByRole("dialog", { name: "Go to" }));
      expect(palette.getByRole('option', { name: 'Unit 1' })).toBeTruthy();
      fireEvent.click(palette.getByRole('option', { name: 'Biology / Unit 1' }));
      await waitFor(() => expect(location.hash).toBe(`#/folder/${child.id}`));
    };
    for (const [command, store] of [
      ['New note', noteStore],
      ['New quiz', quizStore],
      ['New presentation', deckStore]
    ] as const) {
      await openChild();
      fireEvent.keyDown(await search(command), { key: 'Enter' });
      await waitFor(() => expect(store.all().some((item) => item.folderId === child.id)).toBe(true));
    }
  });

  it('starting the sample again does not replace edits made to the first sample set (#276)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    const edited = `${editingTextarea.value}\nExtra line.`;
    fireEvent.change(editingTextarea, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save notes' })).toBeNull());
    expect(loadRecent().find((row) => row.sourceMarkdown === edited)?.id).toBe('sample000');

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.change(await screen.findByRole('combobox', { name: 'Go to a screen, set or action' }), { target: { value: 'sample' } });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Go to a screen, set or action' }), { key: 'Enter' });
    await waitFor(() => expect(loadRecent().some((row) => row.sourceMarkdown === SAMPLE_MARKDOWN)).toBe(true));
    const rows = loadRecent();
    const fresh = rows.find((row) => row.sourceMarkdown === SAMPLE_MARKDOWN)!;
    expect(fresh.id).not.toBe('sample000');
    expect(rows.find((row) => row.sourceMarkdown === edited)?.id).toBe('sample000');
  });

  it('shows a server error alert and keeps the pasted text', async () => {
    installFetch({ failGenerate: true });
    render(<App />);
    const textarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '# Notes\n\nPhotosynthesis makes glucose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Too little text to blank safely.');
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toContain('Photosynthesis');
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
  });

  it('retries a failed Regenerate in place, without closing the open set (#225)', async () => {
    const { calls } = installFetch({ failGenerateCalls: [2] });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(editingTextarea, { target: { value: `${editingTextarea.value}\nExtra line.` } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    // The set stays open behind the error; retrying must not reopen it from scratch.
    expect(screen.getByRole('button', { name: 'Save notes' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Back on the set overview with the editor closed, and the new exercise opens from there.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save notes' })).toBeNull());
    await goToMode('Fill in blanks');
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(3);
  });

  it('keeps answers typed while a failed difficulty change waits for Try again', async () => {
    const { calls } = installFetch({ failGenerateCalls: [2] });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'alpha' } });
    openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Gentle' }));
    expect((await screen.findByRole('alert')).textContent).toContain('hit a problem generating blanks');
    // Close the settings sheet and keep typing while the error is showing.
    fireEvent.click(within(document.querySelector<HTMLElement>('.play')!).getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'gamma' } });
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(3));
    await waitFor(() => expect((screen.getByLabelText('Blank 1') as HTMLInputElement).value).toBe('gamma'));
    expect((screen.getByLabelText('Blank 2') as HTMLInputElement).value).toBe('beta');
  });

  it('caps set note edits by UTF-8 bytes, so they cannot become notes the set cannot reopen (#357)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Cards ?\d*$/ }));
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(editingTextarea, { target: { value: 'é'.repeat(60_000) } });
    expect(editingTextarea.value).toBe('é'.repeat(51_200));
    expect(new TextEncoder().encode(editingTextarea.value)).toHaveLength(100 * 1024);
    expect(screen.getByText(/That paste was cut at 100 KB/)).toBeTruthy();
  });

  it('switching sets with unsaved edited notes clears the old text’s score (#357)', async () => {
    installFetch();
    render(<App />);
    createOwnSet();
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();
    const ownId = loadRecent().find((row) => row.sourceMarkdown === OWN_NOTES)!.id;
    expect(loadRecent().find((row) => row.id === ownId)?.score).toEqual({ correct: 2, total: 2 });

    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    const edited = `${editingTextarea.value}\nExtra line.`;
    fireEvent.change(editingTextarea, { target: { value: edited } });

    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    const own = loadRecent().find((row) => row.id === ownId);
    expect(own?.sourceMarkdown).toBe(edited);
    expect(own?.score).toBeNull();
  });

  it('regenerating edited notes keeps the set id, address and progress (#276)', async () => {
    installFetch();
    render(<App />);
    createOwnSet();
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const oldId = loadRecent().find((r) => r.sourceMarkdown === OWN_NOTES)!.id;
    expect(oldId).not.toBe(recentIdFor(OWN_NOTES));
    updateStoredProgress(oldId, (p) => ({
      ...p,
      mastery: { card_0123456789abcdef: 2 },
      edits: { added: [{ term: 'Lactate', definition: 'Made without oxygen' }] }
    }));

    await goToSet();
    await pickMore('Edit notes');
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    const edited = `${editingTextarea.value}\nExtra line.`;
    fireEvent.change(editingTextarea, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save notes' })).toBeNull());

    // One saved set, under the same random id; editing the notes did not rekey it.
    const saved = loadRecent();
    expect(saved.map((r) => r.sourceMarkdown)).toEqual([edited]);
    expect(saved[0]!.id).toBe(oldId);
    expect(loadProgress(oldId).mastery).toEqual({ card_0123456789abcdef: 2 });
    expect(loadProgress(oldId).edits.added).toEqual([{ term: 'Lactate', definition: 'Made without oxygen' }]);
  });

  it('retries a failed grading operation as grading, without regenerating or erasing answers', async () => {
    const { calls } = installFetch({ failGradeTimes: 1 });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });

    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect((await screen.findByRole('alert')).textContent).toContain('Grading is temporarily unavailable.');
    expect(calls.filter((call) => call.url === '/api/grade')).toHaveLength(1);
    expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();
    expect(calls.filter((call) => call.url === '/api/grade')).toHaveLength(2);
    expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(1);
    expect((screen.getByLabelText('Blank 1, correct') as HTMLInputElement).value).toBe('mitochondria');
    expect((screen.getByLabelText('Blank 2, correct') as HTMLInputElement).value).toBe('glucose');
  });

  it('opens a quiz by its address over a saved exercise', async () => {
    installFetch();
    seedExerciseSession();
    const quiz = createQuiz({ title: 'Cells', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: '' }] })!;
    quizStore.put(quiz);
    window.history.replaceState(null, '', `#/quiz/${quiz.id}`);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Ready' })).toBeTruthy();
  });

  it('restores a saved exercise, and New set has no Clear history to wipe it (#216)', async () => {
    const { calls } = installFetch();
    seedExerciseSession();

    render(<App />);
    // Listed nowhere else, so this is the only way back to it.
    expect((await screen.findByLabelText('Blank 1')) as HTMLInputElement).toMatchObject({ value: 'mitochondria' });
    expect(screen.queryByLabelText('Your notes')).toBeNull();
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);

    // Nothing in Pick up, so nothing to clear; the open exercise stays saved.
    goHome();
    expect(screen.queryByRole('button', { name: 'Clear history' })).toBeNull();
    expect(loadSession()?.exercise).not.toBeNull();
  });

  it('starts on Home at the bare address, with the last set\'s answers kept for when it is opened', async () => {
    installFetch();
    render(<App />);
    createOwnSet();
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    const address = window.location.hash;
    cleanup();

    window.history.replaceState(null, '', '/');
    render(<App />);
    expect(screen.getByLabelText('Your notes')).toBeTruthy();
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
    cleanup();

    window.location.hash = address;
    render(<App />);
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('mitochondria');
  });

  it('reopens the addressed set with its typed answers after an engine update', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    cleanup();
    const saved = loadSession()!;
    saveSession({ ...saved, exercise: { ...saved.exercise!, algorithmVersion: 'blanklearn-cloze-v0' } });

    // Same address, as on a reload.
    expect(window.location.hash).toMatch(/^#\/set\/.+\/blanks$/);
    render(<App />);
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('mitochondria');
  });

  it('keeps the open set\'s answers when the app next starts at another set\'s address', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    await screen.findByLabelText('Blank 1');
    const first = window.location.hash;
    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'typed here' } });
    const second = window.location.hash;
    expect(second).not.toBe(first);
    cleanup();

    window.location.hash = first;
    render(<App />);
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');
    cleanup();
    window.location.hash = second;
    render(<App />);
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('typed here');
  });

  it('restores the New set draft after reload while a set is open (#194)', async () => {
    installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Draft notes\n\nUnsent text that must survive.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    cleanup();
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    goHome();
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe(
      '# Draft notes\n\nUnsent text that must survive.'
    );
  });

  it('keeps unfinished answers per set across switches, until Reset answers (#195)', async () => {
    installFetch();
    render(<App />);
    createOwnSet();
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });

    // A second set starts blank; the first set's answer stays stored.
    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');

    // Back to the first set: the unfinished answer is there again.
    const reopen = async (title: string) => {
      goHome();
      const region = screen.getByRole('region', { name: 'Recent' });
      const row = within(region).getAllByRole('button').find((b) => b.textContent?.includes(title));
      expect(row, `Pick up row ${title}`).toBeTruthy();
      fireEvent.click(row!);
      await goToMode('Fill in blanks');
      expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    };
    await reopen('Cellular');
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('mitochondria');

    // Accidental Reset is harmless. Escape returns focus to the action.
    openSettings();
    const reset = screen.getByRole('button', { name: 'Reset answers' });
    fireEvent.click(reset);
    expect(screen.getByLabelText('Blank 1')).toHaveProperty('value', 'mitochondria');
    const warning = screen.getByRole('alertdialog', { name: 'Reset answers?' });
    const cancelReset = within(warning).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancelReset);
    fireEvent.keyDown(cancelReset, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog', { name: 'Reset answers?' })).toBeNull();
    expect(document.activeElement).toBe(reset);
    await reopen('Other notes');
    await reopen('Cellular');
    expect(screen.getByLabelText('Blank 1')).toHaveProperty('value', 'mitochondria');

    // Explicitly clearing removes the stored copy too.
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Reset answers' }));
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Reset answers?' })).getByRole('button', { name: 'Clear answers' }));
    await reopen('Other notes');
    await reopen('Cellular');
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');
  });

  it('stored answers survive a reload, undoing a delete brings them back, and Delete all drops them (#195)', async () => {
    installFetch();
    const { unmount } = render(<App />);
    createOwnSet();
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');

    const reopen = async (title: string) => {
      goHome();
      const region = screen.getByRole('region', { name: 'Recent' });
      const row = within(region).getAllByRole('button').find((b) => b.textContent?.includes(title));
      expect(row, `Pick up row ${title}`).toBeTruthy();
      fireEvent.click(row!);
      await goToMode('Fill in blanks');
      return (await screen.findByLabelText('Blank 1')) as HTMLInputElement;
    };

    // A reload brings the stashed answers back from storage.
    unmount();
    history.replaceState(null, '', '/');
    render(<App />);
    expect((await reopen('Cellular')).value).toBe('mitochondria');

    // Clearing by hand clears the stored copy too.
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: '' } });
    await reopen('Other notes');
    expect((await reopen('Cellular')).value).toBe('');

    // Type again, leave the set, delete it from the list, then Undo:
    // the stored answers come back with the set.
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    await reopen('Other notes');
    await goToSets();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Select .*Cellular/ }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected sets' })).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect((await reopen('Cellular')).value).toBe('mitochondria');

    // Delete all sets drops the stored answers: recreating the set starts blank.
    await reopen('Other notes');
    history.pushState(null, '', '/#/settings/data');
    window.dispatchEvent(new PopStateEvent('popstate'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete sets and progress' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Home' }));
    createOwnSet();
    await openBlanks();
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');
  });

  it('does not reopen study after leaving while deck cards are being saved', async () => {
    const { pending } = installControlledFetch();
    deckStore.put(parseDeck({
      id: 'deckrace123', title: 'Plants', folderId: null, createdAt: 1, updatedAt: 1, theme: 'auto',
      slides: [{ title: 'Photosynthesis', points: ['Plants take in carbon dioxide.'] }]
    })!);
    history.replaceState(null, '', '/#/study');
    render(<App />);
    await screen.findByRole('heading', { name: 'Study', level: 1 });
    fireEvent.click(await screen.findByRole('button', { name: /^Flashcards/ }));
    await waitFor(() => expect(pending.generate).toHaveLength(1));
    goHome();
    await waitFor(() => expect(location.hash).toBe('#/'));
    await resolvePending(pending.generate[0], fakeResponse(makeGenerateResponse()));
    await waitFor(() => expect(loadRecent().some((row) => row.title === 'Plants')).toBe(true));
    expect(pending.generate).toHaveLength(1);
    expect(location.hash).toBe('#/');
    expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    // A fresh attempt from Study still opens the saved conversion.
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Study' }));
    await screen.findByRole('heading', { name: 'Study', level: 1 });
    fireEvent.click(await screen.findByRole('button', { name: /^Flashcards/ }));
    await waitFor(() => expect(pending.generate).toHaveLength(2));
    await resolvePending(pending.generate[1], fakeResponse(makeGenerateResponse()));
    await waitFor(() => expect(location.hash).toMatch(/^#\/set\/.+\/flashcards$/));
  });

  it('New set invalidates an in-flight generation response', async () => {
    const { pending } = installControlledFetch();
    seedExerciseSession();
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    // Choosing a difficulty makes new blanks right away.
    openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Gentle' }));
    await waitFor(() => expect(pending.generate).toHaveLength(1));
    goHome();
    expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();

    await resolvePending(pending.generate[0], fakeResponse(makeGenerateResponse()));
    await waitFor(() => {
      expect(screen.queryByLabelText('Blank 1')).toBeNull();
      expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    });
  });

  it('New set invalidates an in-flight grading response', async () => {
    const { pending } = installControlledFetch();
    seedExerciseSession();
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    await waitFor(() => expect(pending.grade).toHaveLength(1));
    goHome();
    expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();

    await resolvePending(pending.grade[0], fakeResponse(makeGradeResponse()));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '1 of 2 correct' })).toBeNull();
      expect(screen.getByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    });
  });
});

describe('page title', () => {
  it('names the tab after the screen, folder and note', async () => {
    installFetch();
    const folder = createFolder('Biology')!;
    const note = createNote({ title: 'Cells', body: 'x', folderId: folder.id });
    history.replaceState(null, '', '/#/notes');
    render(<App />);
    await waitFor(() => expect(document.title).toBe('Notes · BlankLearn'));
    history.pushState(null, '', '/#/sets');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(document.title).toBe('Sets and quizzes · BlankLearn'));
    history.pushState(null, '', `/#/folder/${folder.id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(document.title).toBe('Biology · BlankLearn'));
    history.pushState(null, '', `/#/note/${note.id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(document.title).toBe('Cells · BlankLearn'));
  });

  it('opens an old library link as Notes, and fixes the address in place', async () => {
    installFetch();
    createNote({ title: 'Cells', body: 'x' });
    history.replaceState(null, '', '/#/library');
    const entries = history.length;
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Notes' })).toBeTruthy();
    expect(screen.getByText('Cells')).toBeTruthy();
    await waitFor(() => expect(location.hash).toBe('#/notes'));
    expect(history.length).toBe(entries);
  });
});

describe('an unknown address', () => {
  it('says the page was not found, keeps the address, and goes Home from there', async () => {
    installFetch();
    history.replaceState(null, '', '/#/nope/not-here');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(location.hash).toBe('#/nope/not-here');
    expect(document.title).toBe('Page not found · BlankLearn');
    fireEvent.click(screen.getByRole('button', { name: 'Go to Home' }));
    await waitFor(() => expect(location.hash).toBe('#/'));
    expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull();
  });

  it('shows the same page when the address changes to one later', async () => {
    installFetch();
    history.replaceState(null, '', '/#/notes');
    render(<App />);
    await screen.findByRole('heading', { name: 'Notes' });
    history.pushState(null, '', '/#/sett1ngs');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(location.hash).toBe('#/sett1ngs');
  });
});

describe('making a set from a note', () => {
  it('reuses an identical set where it is, instead of moving it into the note\'s folder', async () => {
    installFetch();
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const note = createNote({ title: 'Cells', body: 'The mitochondria makes glucose energy.', folderId: chemistry.id });
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: noteMarkdown(note), difficulty: 45, blankCount: 2 }, Date.now()));
    saveRecent(loadRecent().map((row) => ({ ...row, folderId: biology.id })));
    const id = loadRecent()[0]!.id;
    history.replaceState(null, '', `/#/note/${note.id}`);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^More for / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make a study set' }));
    await waitFor(() => expect(noteStore.get(note.id)?.setId).toBe(id));
    expect(loadRecent().find((row) => row.id === id)?.folderId).toBe(biology.id);
  });

  it('puts a new set in the note\'s folder', async () => {
    installFetch();
    const chemistry = createFolder('Chemistry')!;
    const note = createNote({ title: 'Cells', body: 'The mitochondria makes glucose energy.', folderId: chemistry.id });
    history.replaceState(null, '', `/#/note/${note.id}`);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^More for / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make a study set' }));
    await waitFor(() => expect(noteStore.get(note.id)?.setId).toBeTruthy());
    expect(loadRecent().find((row) => row.id === noteStore.get(note.id)?.setId)?.folderId).toBe(chemistry.id);
  });
});

describe('links to deleted sets', () => {
  it('fixes the address when the linked set is gone, even from another page', async () => {
    installFetch();
    history.replaceState(null, '', '/#/notes');
    render(<App />);
    await waitFor(() => expect(document.title).toBe('Notes · BlankLearn'));
    history.pushState(null, '', '/#/set/zzzz9999');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText(/isn't saved in this browser/)).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe('#/sets'));
  });

  it('rewrites an old mode address to the canonical one', async () => {
    installFetch();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.', difficulty: 45, blankCount: 2 }, Date.now()));
    const id = loadRecent()[0]!.id;
    history.replaceState(null, '', `/#/set/${id}/blanks`);
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    // The pre-rename address for blanks, opened while blanks is already showing.
    history.pushState(null, '', `/#/set/${id}/notes`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(window.location.hash).toBe(`#/set/${id}/blanks`));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
  });

  it('rewrites an old mode address in place when the set opens from it', async () => {
    installFetch();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.', difficulty: 45, blankCount: 2 }, Date.now()));
    const id = loadRecent()[0]!.id;
    history.replaceState(null, '', '/#/notes');
    render(<App />);
    await waitFor(() => expect(document.title).toBe('Notes · BlankLearn'));
    history.pushState(null, '', `/#/set/${id}/notes`);
    const entries = history.length;
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(`#/set/${id}/blanks`));
    // Canonicalized by replacement: opening the set added no extra entry.
    expect(history.length).toBe(entries);
  });

  it('rewrites the old #/chat and #/create addresses to Ask AI in place when Back lands on them', async () => {
    installFetch();
    history.replaceState(null, '', '/');
    render(<App />);
    expect(await screen.findByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    // Arrive at the old spelling the way Back does.
    history.pushState(null, '', '/#/chat');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(document.title).toBe('Ask AI · BlankLearn'));
    await waitFor(() => expect(window.location.hash).toBe('#/ask'));
    // Rewritten in place: the entry count is the one push we made, not a push more.
    const entries = history.length;
    history.pushState(null, '', '/#/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    history.pushState(null, '', '/#/chat');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(window.location.hash).toBe('#/ask'));
    expect(history.length).toBe(entries + 2);
  });
});

describe('paste-first entry', () => {
  const pasteInto = (el: Element, text: string) =>
    fireEvent.paste(el, { clipboardData: { getData: () => text } });
  const LONG_PASTE = `${GENERATION_INPUT.sourceMarkdown}\n\nThe Krebs cycle runs in the matrix and feeds electrons forward.`;

  it('never makes a set out of a paste on its own', () => {
    const { calls } = installFetch();
    render(<App />);
    const textarea = screen.getByLabelText('Your notes');
    pasteInto(textarea, LONG_PASTE);
    fireEvent.change(textarea, { target: { value: LONG_PASTE } });
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
    expect(screen.getByRole('button', { name: 'Create set' })).toBeTruthy();
  });

  it('keeps what was pasted as a note, with no set made', async () => {
    const { calls } = installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: LONG_PASTE } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as note' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/note\/[a-z0-9]+$/));
    expect(noteStore.all()).toMatchObject([{ title: 'Cells', body: expect.stringContaining('Krebs cycle') }]);
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
    expect(loadRecent()).toEqual([]);
    goHome();
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('');
  });

  it('generates with Cmd/Ctrl+Enter from the editor', async () => {
    const { calls } = installFetch();
    render(<App />);
    const textarea = screen.getByLabelText('Your notes');
    fireEvent.change(textarea, { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(1);
  });
});

describe('set backup restore', () => {
  it('restores exam settings into a fresh library', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(within(await goToSets()).getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cards' }));
    const backup = buildBackup({
      title: 'Cells',
      sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.',
      difficulty: 45,
      edits: {},
      cards: [],
      examDate: '2026-03-01',
      examCapacity: 12
    });
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [new File([backup], 'cells.blanklearn.json', { type: 'application/json' })] } });

    await waitFor(() => expect(loadRecent()[0]).toMatchObject({ examDate: '2026-03-01', examCapacity: 12 }));
  });
});

describe('first screen: files and recent quizzes', () => {
  const file = (name: string, text: string) => new File([text], name, { type: 'text/plain' });

  it('sends a file dropped on Home to Notes, like every other page, and keeps what was typed', async () => {
    const { calls } = installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'My typed draft stays.' } });
    fireEvent.drop(screen.getByRole('region', { name: 'Add notes' }), { dataTransfer: { files: [file('Unit 4 Exam Notes.txt', 'The mitochondria makes glucose energy.')], types: ['Files'] } });
    const dialog = await screen.findByRole('dialog', { name: 'Add sources' });
    const add = (await within(dialog).findByRole('button', { name: 'Add' })) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);

    const notes = await screen.findByRole('region', { name: 'Notes' });
    expect(await within(notes).findByText('Unit 4 Exam Notes')).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
    goHome();
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('My typed draft stays.');
  });

  it('knows a card file again when its set was saved before titles kept their #', async () => {
    installFetch();
    const sourceMarkdown = notesFromCards('C', [{ term: 'var', definition: 'infers a type' }]);
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown, difficulty: 45, blankCount: 1 }, Date.now()));
    render(<App />);
    fireEvent.drop(screen.getByRole('region', { name: 'Add notes' }), { dataTransfer: { files: [file('C#.csv', 'var,infers a type')], types: ['Files'] } });
    const dialog = await screen.findByRole('dialog', { name: 'Add sources' });
    const add = (await within(dialog).findByRole('button', { name: 'Add' })) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    expect(await screen.findByText('1 set is already saved.')).toBeTruthy();
    expect(loadRecent()).toHaveLength(1);
  });

  it('says why a file dropped on Home cannot be read, and splits one too long for a set', async () => {
    const { calls } = installFetch();
    render(<App />);
    fireEvent.drop(screen.getByRole('region', { name: 'Add notes' }), { dataTransfer: { files: [file('lecture.pages', 'whatever'), file('huge.md', 'a '.repeat(60 * 1024))], types: ['Files'] } });
    const dialog = await screen.findByRole('dialog', { name: 'Add sources' });
    expect(await within(dialog).findByText(/lecture\.pages is in a format BlankLearn can't read/)).toBeTruthy();
    expect(await within(dialog).findByText(/in 2 notes/)).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
  });

  it('keeps the text when making the set fails, and Try again opens the set (#200, #225)', async () => {
    const { calls } = installFetch({ failGenerateTimes: 1 });
    render(<App />);
    const text = '# Cells\n\nThe mitochondria makes glucose energy.';
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await openBlanks();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2);
  });

  it('opens a pre-#276 hash link through its migrated random id', async () => {
    installFetch();
    const notes = '# Cells\n\nThe mitochondria makes glucose energy.';
    const legacy = recentIdFor(notes);
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([{ id: legacy, title: 'Cells', sourceMarkdown: notes, difficulty: 45, blankCount: 2, updatedAt: 1, score: null }])
    );
    history.replaceState(null, '', `/#/set/${legacy}/blanks`);
    render(<App />);

    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const migrated = loadRecent()[0]!;
    expect(migrated.id).not.toBe(legacy);
    expect(migrated.legacyId).toBe(legacy);
    await waitFor(() => expect(window.location.hash).toBe(`#/set/${migrated.id}/blanks`));
  });

  it('a retry reopens a saved set in its overview mode, not blanks (#225)', async () => {
    installFetch({ failGenerateTimes: 1 });
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.', difficulty: 45, blankCount: 2 }, Date.now()));
    render(<App />);
    fireEvent.click(within(await goToSets()).getByRole('button', { name: /^Cells/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Overview is the bare set address; blanks would carry the mode suffix.
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/set\/[a-z0-9]{6,24}$/));
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
    expect(onCards()).toBe(true);
  });

  it('lists a quiz under pick up with its score, and reopens it at the saved difficulty', async () => {
    const { calls } = installFetch();
    const { unmount } = render(<App />);
    const cleanupAndRemount = () => {
      unmount();
      clearSavedSession();
      history.replaceState(null, '', '/');
      render(<App />);
    };
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    await startFromDraft();
    openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Expert' }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Expert' }) as HTMLInputElement).checked).toBe(true));
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();

    // New set leaves the set open: resuming it keeps the typed answers without regenerating.
    goHome();
    expect(within(screen.getByRole('region', { name: 'Continue: Cells' })).getByText('1 of 2 right last time')).toBeTruthy();
    fireEvent.click(homeItem(/Cells/)!);
    expect(((await screen.findByLabelText('Blank 1, correct')) as HTMLInputElement).value).toBe('mitochondria');
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2);

    // On a later visit (nothing open) it is regenerated at the saved difficulty.
    cleanupAndRemount();
    fireEvent.click(homeItem(/Cells/)!);
    // A saved set reopens on its own page.
    await goToMode('Fill in blanks');
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const generates = calls.filter((c) => c.url === '/api/generate');
    expect(generates).toHaveLength(3);
    expect(generates[2].body).toEqual({ ...GENERATION_INPUT, difficulty: 90 });

    // Clear history empties Pick up only (#216): the set, its progress, the open set and the draft stay.
    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'A draft in progress' } });
    const storedBefore = localStorage.getItem(RECENT_KEY);
    const progressKeys = Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(homeItem(/Cells/)).toBeUndefined();
    expect(document.activeElement).toBe(screen.getByLabelText('Your notes'));
    expect(localStorage.getItem(RECENT_KEY)).toBe(storedBefore);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'))).toEqual(progressKeys);
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('A draft in progress');
    expect(loadSession()?.generationInput).toEqual({ ...GENERATION_INPUT, difficulty: 90 });
    expect(screen.getByText('Cleared from this list. Nothing was deleted.')).toBeTruthy();

    // Undo brings the list back.
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(homeItem(/Cells/)).toBeTruthy();

    // Opening the still-open set again (here from the list in Study) brings it back too.
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(homeItem(/Cells/)).toBeUndefined();
    fireEvent.click(within(await goToSets()).getByRole('button', { name: /^Cells/ }));
    goHome();
    expect(homeItem(/Cells/)).toBeTruthy();

    // Cleared again, the set is still in Study, and reappears in Pick up once opened again.
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    cleanup();
    clearSavedSession();
    history.replaceState(null, '', '/');
    render(<App />);
    expect(homeItem(/Cells/)).toBeUndefined();
    fireEvent.click(within(await goToSets()).getByRole('button', { name: /^Cells/ }));
    await waitFor(() => expect(onCards()).toBe(true));
    goHome();
    expect(homeItem(/Cells/)).toBeTruthy();
  });

  it('deleting the open set closes it, so a reload does not resurrect it (#230)', async () => {
    installFetch();
    seedExerciseSession();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: GENERATION_INPUT.sourceMarkdown, difficulty: 70, blankCount: 2 }, 1));
    history.replaceState(null, '', `/#/set/${loadRecent()[0]!.id}/blanks`);
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    await goToSets();
    fireEvent.click(screen.getByRole('button', { name: /^More for / }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete / }));
    await waitFor(() => expect(loadSession()?.exercise ?? null).toBeNull());
    expect(loadSession()?.generationInput ?? null).toBeNull();

    // A reload starts clean: no resurrected exercise.
    cleanup();
    history.replaceState(null, '', '/');
    render(<App />);
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
  });

  it('undoing the delete of the open set reopens it with its answers (#230)', async () => {
    installFetch();
    seedExerciseSession();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: GENERATION_INPUT.sourceMarkdown, difficulty: 70, blankCount: 2 }, 1));
    const address = `/#/set/${loadRecent()[0]!.id}/blanks`;
    history.replaceState(null, '', address);
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    await goToSets();
    fireEvent.click(screen.getByRole('button', { name: /^More for / }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete / }));
    // The open set is closed first; only then does Undo mean anything.
    await waitFor(() => expect(loadSession()?.exercise ?? null).toBeNull());
    expect(loadSession()?.generationInput ?? null).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadSession()?.exercise).toBeTruthy());
    expect(loadSession()?.generationInput).toEqual(GENERATION_INPUT);
    expect(loadSession()?.answers).toEqual({ BL000001: 'mitochondria', BL000002: '' });
    expect(within(screen.getByRole('region', { name: 'Sets and quizzes' })).getByRole('button', { name: /^Cells/ })).toBeTruthy();
    // And a reload reopens the restored exercise with its answers.
    cleanup();
    history.replaceState(null, '', address);
    render(<App />);
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('mitochondria');
  });
});

describe('two tabs (#192)', () => {
  it('keeps a set another tab saved when this tab saves from a stale list, and shows it', async () => {
    installFetch();
    render(<App />);
    // Tab A saves a set after this tab (B) loaded an empty Library.
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Tab A notes\n\nSaved elsewhere.', difficulty: 45, blankCount: 1 }, 1));

    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(loadRecent().map((r) => r.title).sort()).toEqual(['Cells', 'Tab A notes']);

    // Another tab's save shows up here without a reload.
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Tab A again\n\nMore notes.', difficulty: 45, blankCount: 1 }, Date.now() + 1));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });
    goHome();
    expect(homeItem(/Tab A again/)).toBeTruthy();
    expect(homeItem(/Tab A notes/)).toBeTruthy();
    expect(homeItem(/Cells/)).toBeTruthy();
  });

  it('shows the blanks of notes edited on another device, keeping what was typed here', async () => {
    const { calls } = installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mito' } });

    const id = loadRecent()[0]!.id;
    const edited = `${GENERATION_INPUT.sourceMarkdown}\nEdited on the phone.`;
    saveRecent(loadRecent().map((row) => (row.id === id ? { ...row, sourceMarkdown: edited } : row)));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });
    const generated = () => calls.filter((call) => call.url === '/api/generate').map((call) => call.body.sourceMarkdown);
    await waitFor(() => expect(generated()).toEqual([GENERATION_INPUT.sourceMarkdown, edited]));
    await waitFor(() => expect((screen.getByLabelText('Blank 1') as HTMLInputElement).value).toBe('mito'));
    expect(loadRecent().map((row) => [row.id, row.sourceMarkdown])).toEqual([[id, edited]]);
  });

  it('changing difficulty after another tab edited the set does not revert those notes (#276)', async () => {
    const { calls } = installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    const id = loadRecent()[0]!.id;
    const edited = `${GENERATION_INPUT.sourceMarkdown}\nEdited in another tab.`;
    saveRecent(loadRecent().map((row) => (row.id === id ? { ...row, sourceMarkdown: edited } : row)));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });

    openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Expert' }));
    await waitFor(() => expect(calls.filter((call) => call.url === '/api/generate')).toHaveLength(2));
    expect(calls.filter((call) => call.url === '/api/generate')[1]!.body.sourceMarkdown).toBe(edited);
    expect(loadRecent().find((row) => row.id === id)?.sourceMarkdown).toBe(edited);
  });

  it('keeps sets a failed write left unsaved, and saves them with the next write that works', async () => {
    const { calls } = installFetch();
    const realSetItem = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === RECENT_KEY) throw new DOMException('full', 'QuotaExceededError');
      realSetItem.call(this, key, value);
    });
    render(<App />);
    const create = async (text: string) => {
      goHome();
      fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
      await openBlanks();
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate').length).toBeGreaterThan(0));
      expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    };
    await create('# First\n\nThe mitochondria makes glucose energy.');
    await create('# Second\n\nThe mitochondria makes glucose energy.');
    goHome();
    expect(homeItem(/First/)).toBeTruthy();
    expect(homeItem(/Second/)).toBeTruthy();
    expect(localStorage.getItem(RECENT_KEY)).toBeNull();

    setItem.mockRestore();
    await create('# Third\n\nThe mitochondria makes glucose energy.');
    expect(loadRecent().map((r) => r.title).sort()).toEqual(['First', 'Second', 'Third']);
    goHome();
    expect(homeItem(/First/)).toBeTruthy();
  });
});

describe('Library size (#191)', () => {
  it('keeps all 51 sets when a 51st is created', async () => {
    installFetch();
    let list = loadRecent();
    for (let i = 0; i < 50; i += 1) list = upsertRecent(list, { sourceMarkdown: `# Set ${i}\n\nNotes ${i}.`, difficulty: 45, blankCount: 1 }, i + 1);
    saveRecent(list);
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const titles = loadRecent().map((r) => r.title);
    expect(titles).toHaveLength(51);
    expect(titles).toContain('Set 0');
    expect(titles[0]).toBe('Cells');
    // Pick up stays short; the full list is one click away.
    goHome();
    expect(screen.getByRole('button', { name: 'All sets and quizzes' })).toBeTruthy();
  });
});

describe('storage write failures (#193)', () => {
  it('shows a banner that stays when creating a set cannot be saved, and Retry saves it', async () => {
    installFetch();
    const realSetItem = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('blanklearn:')) throw new DOMException('full', 'QuotaExceededError');
      realSetItem.call(this, key, value);
    });
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    // The set stays open in memory, but nothing claims it was saved.
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const banner = () => screen.queryAllByRole('alert').find((el) => el.textContent?.startsWith('Not saved'));
    expect(banner()?.textContent).toContain('Not saved: browser storage is full.');
    expect(loadRecent()).toEqual([]);
    expect(within(banner()!).getByRole('button', { name: 'Export backup' })).toBeTruthy();

    // Still full: Retry keeps the banner.
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Retry' }));
    expect(banner()?.textContent).toContain('Still not saved.');

    // Manage notes opens Notes, where the big things are; the banner stays.
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Manage notes' }));
    expect(screen.getByRole('heading', { name: 'Notes' })).toBeTruthy();
    expect(banner()).toBeTruthy();

    setItem.mockRestore();
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(banner()).toBeUndefined());
    expect(loadRecent().map((r) => r.title)).toEqual(['Cells']);
    expect(loadSession()?.generationInput?.sourceMarkdown).toBe(GENERATION_INPUT.sourceMarkdown);
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('waits for queued retry writes before claiming they were saved', async () => {
    installFetch();
    const store = { setItem: () => { throw new DOMException('full', 'QuotaExceededError'); }, removeItem: vi.fn() };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const flush = vi.spyOn(storage, 'flushClientStorage').mockReturnValue(pending);
    try {
      persist('blanklearn:retry-test', () => 'learner work', undefined, store);
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(screen.queryByText('Saved.')).toBeNull();
      await act(async () => {
        // IndexedDB reports an asynchronous rejection after retryUnsaved returned true.
        persist('blanklearn:retry-test', () => 'learner work', undefined, store);
        finish();
      });
      expect(await screen.findByText('Still not saved.')).toBeTruthy();
      expect(screen.queryByText('Saved.')).toBeNull();
    } finally {
      finish();
      flush.mockRestore();
    }
  });

  it('waits for a newer write that superseded the retry', async () => {
    installFetch();
    const store = { setItem: () => { throw new DOMException('full', 'QuotaExceededError'); }, removeItem: vi.fn() };
    let finishOld!: () => void;
    let finishNew!: () => void;
    const oldTail = new Promise<void>((resolve) => { finishOld = resolve; });
    const newTail = new Promise<void>((resolve) => { finishNew = resolve; });
    const flush = vi.spyOn(storage, 'flushClientStorage').mockReturnValue(oldTail);
    try {
      persist('blanklearn:retry-test', () => 'older work', undefined, store);
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

      // IndexedDB may skip the older write when a newer edit queues for the same key.
      flush.mockReturnValue(newTail);
      await act(async () => { finishOld(); });
      expect(screen.queryByText('Saved.')).toBeNull();
      expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);

      await act(async () => {
        persist('blanklearn:retry-test', () => 'newer work', undefined, store);
        finishNew();
      });
      expect(await screen.findByText('Still not saved.')).toBeTruthy();
      expect(screen.queryByText('Saved.')).toBeNull();
    } finally {
      finishOld();
      finishNew();
      flush.mockRestore();
    }
  });

  it('does not keep following queued writes indefinitely or claim success', async () => {
    installFetch();
    const store = { setItem: () => { throw new DOMException('full', 'QuotaExceededError'); }, removeItem: vi.fn() };
    const flush = vi.spyOn(storage, 'flushClientStorage').mockImplementation(() => Promise.resolve());
    try {
      persist('blanklearn:retry-test', () => 'learner work', undefined, store);
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Storage is still busy. Saving could not be confirmed.')).toBeTruthy();
      expect(screen.queryByText('Saved.')).toBeNull();
      expect(flush).toHaveBeenCalledTimes(8);
    } finally {
      flush.mockRestore();
    }
  });

  it('names a blocked browser, and a later save that works clears the banner', async () => {
    installFetch();
    const realSetItem = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === RECENT_KEY) throw new DOMException('denied', 'SecurityError');
      realSetItem.call(this, key, value);
    });
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByText(/the browser blocked storage\./)).toBeTruthy();

    setItem.mockRestore();
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(loadRecent()[0]?.score).toEqual({ correct: 1, total: 2 });
  });
});

describe('library replaced in another tab (D2)', () => {
  it('shows the reload notice when another tab deletes or restores the library', async () => {
    installFetch();
    render(<App />);
    expect(await screen.findByRole('heading', { name: /^(Home|What are you studying\?)$/ })).toBeTruthy();
    expect(screen.queryByText(/Your saved work was replaced in another tab/)).toBeNull();

    // Another tab deletes everything. In a real browser this tab learns of
    // it through the storage-cleared broadcast (a null-key storage event);
    // dispatching that event is how the browser would deliver it here.
    vi.resetModules();
    const otherTab = await import('../../src/client/clientStorage');
    otherTab.clearAllClientStorageEntries();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    });

    expect(await screen.findByText('Your saved work was replaced in another tab (deleted or restored). Reload to continue.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /reload/i })).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { clearSavedSession, loadSession, saveSession } from '../../src/client/storage';
import { loadRecent, RECENT_KEY, recentIdFor, saveRecent, upsertRecent } from '../../src/client/recent';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { resetSaveHealth } from '../../src/client/saveHealth';
import type { GenerateResponse } from '../../src/core/types';
import { GENERATION_INPUT, makeGenerateResponse, makeGradeResponse } from './fixtures';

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

/** Difficulty is a sub-option: open it (if closed) and return the slider. */
function difficultySlider(): HTMLElement {
  if (!screen.queryByRole('slider')) fireEvent.click(screen.getByRole('button', { name: /^Difficulty:/ }));
  return screen.getByLabelText('Difficulty');
}

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
  // Screens live in the address (#/library, #/set/…); start every test at the first screen.
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('BlankLearn App flow', () => {
  it('skip link moves focus to the main panel without leaving the current route', async () => {
    installFetch();
    render(<App />);
    const hashBefore = window.location.hash;
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(window.location.hash).toBe(hashBefore);
    expect(document.activeElement).toBe(document.getElementById('document-panel'));
    // Still on the same first screen, not routed home by the fragment.
    expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();
  });

  it('runs paste → difficulty → generate → type → check → retry incorrect → perfect score', async () => {
    const { calls } = installFetch();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'BlankLearn' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();

    // No disabled buttons on the first screen.
    expect(screen.getAllByRole('button').filter((b) => (b as HTMLButtonElement).disabled)).toHaveLength(0);
    expect(screen.queryByText('Blank density')).toBeNull();
    // The rail is navigation only; difficulty stays collapsed until asked for.
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Main' }).textContent).toMatch(/^New setCreate with AIDashboardLibraryReviewAsk AI(⌘|Ctrl)J$/);
    // With no history there is no "pick up" list, only the sample bar.
    expect(screen.queryByRole('heading', { name: 'Pick up' })).toBeNull();

    fireEvent.change(difficultySlider(), { target: { value: '70' } });
    expect(screen.getByText('Demanding')).toBeTruthy();
    const sourceText = SAMPLE_MARKDOWN;

    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    const blank1 = (await screen.findByLabelText('Blank 1')) as HTMLInputElement;
    const blank2 = (await screen.findByLabelText('Blank 2')) as HTMLInputElement;

    const generateCall = calls.find((c) => c.url === '/api/generate');
    expect(generateCall?.body).toEqual({ sourceMarkdown: sourceText, difficulty: 70 });
    expect(document.querySelector('.cloze-document')?.textContent).not.toContain('⟦BL');
    expect(screen.queryByLabelText('Your notes')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Main' }).textContent).toContain('Cellular respiration feedback');
    // The sample is a set like any other: it is saved, so the library can find it again.
    expect(loadRecent().map((item) => item.title)).toEqual(['Cellular respiration feedback']);

    fireEvent.change(blank1, { target: { value: 'mitochondria' } });
    fireEvent.change(blank2, { target: { value: 'oxygen' } });
    expect(screen.getByText('2 of 2 answered')).toBeTruthy();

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
    expect(gradeCall?.body.generationInput).toEqual({ sourceMarkdown: sourceText, difficulty: 70 });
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
      expect(saved?.generationInput).toEqual({ sourceMarkdown: sourceText, difficulty: 70 });
      expect(saved?.grade?.score.correct).toBe(1);
    });

    fireEvent.click(screen.getAllByRole('button', { name: /Retry incorrect/ })[0]);
    await waitFor(() => {
      const retryBlank = screen.getByLabelText('Blank 2') as HTMLInputElement;
      expect(retryBlank.value).toBe('');
      expect(retryBlank.readOnly).toBe(false);
    });
    expect((screen.getByLabelText('Blank 1, correct') as HTMLInputElement).value).toBe('mitochondria');
    expect(screen.getByText(/Retrying 1 missed blank/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check again' })[0]);
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Copy Anki cloze' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('{{c1::mitochondria}}');
    expect(writeText.mock.calls[0][0]).toContain('{{c2::glucose}}');

    // Notes are edited on the set's home; the blanks then say they're out of date.
    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(editingTextarea, { target: { value: `${editingTextarea.value}\nExtra line.` } });
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Fill in blanks/ }));
    expect(screen.getByText(/Notes or difficulty changed/)).toBeTruthy();
  });

  it('Anki export before checking explains itself instead of writing placeholders (#197)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Copy Anki cloze' }));
    expect(await screen.findByText(/Check your answers first/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download .txt' }));
    expect(screen.getAllByText(/Check your answers first/)).toHaveLength(1);
    expect(screen.queryByText(/Downloaded blanklearn-anki/)).toBeNull();
  });

  it('counts only newly submitted answers toward attempts and review (#201)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    const progress = () => loadProgress(recentIdFor(SAMPLE_MARKDOWN));

    // One correct answer and one blank left empty: only the filled blank counts.
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check answers' }));
    await waitFor(() => expect(progress().attempts).toHaveLength(1));
    expect(progress().attempts[0]).toMatchObject({ mode: 'notes', correct: 1, total: 1, missed: [] });

    // Checking the unchanged answers again adds no attempt.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByRole('heading', { name: '1 of 2 correct' });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(progress().attempts).toHaveLength(1);

    // Filling the blank and checking counts just that new answer; the full score still shows.
    fireEvent.click(screen.getAllByRole('button', { name: /Retry incorrect/ })[0]);
    await waitFor(() => expect((screen.getByLabelText('Blank 2') as HTMLInputElement).value).toBe(''));
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(progress().attempts).toHaveLength(2));
    expect(progress().attempts[1]).toMatchObject({ mode: 'notes', correct: 1, total: 1, missed: [] });
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();
  });

  it('shows a server error alert and keeps the pasted text', async () => {
    installFetch({ failGenerate: true });
    render(<App />);
    const textarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '# Notes\n\nPhotosynthesis makes glucose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Too little text to blank safely.');
    expect(textarea.value).toContain('Photosynthesis');
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
  });

  it('retries a failed Regenerate in place, without closing the open set (#225)', async () => {
    const { calls } = installFetch({ failGenerateCalls: [2] });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    fireEvent.change(editingTextarea, { target: { value: `${editingTextarea.value}\nExtra line.` } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    // The set stays open behind the error; retrying must not reopen it from scratch.
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Back on the set overview with the editor closed, and the new exercise opens from there.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Regenerate' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Fill in blanks/ }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(3);
  });

  it('regenerating edited notes replaces the set and moves its progress (#196)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const oldId = recentIdFor(SAMPLE_MARKDOWN);
    updateStoredProgress(oldId, (p) => ({
      ...p,
      mastery: { card_0123456789abcdef: 2 },
      edits: { added: [{ term: 'Lactate', definition: 'Made without oxygen' }] }
    }));

    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    const editingTextarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    const edited = `${editingTextarea.value}\nExtra line.`;
    fireEvent.change(editingTextarea, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Regenerate' })).toBeNull());

    // One saved set, under the edited notes; the old row is gone.
    const saved = loadRecent();
    expect(saved.map((r) => r.sourceMarkdown)).toEqual([edited]);
    const newId = recentIdFor(edited);
    expect(saved[0]!.id).toBe(newId);
    // Progress moved to the new id; nothing is stranded under the old one.
    expect(loadProgress(newId).mastery).toEqual({ card_0123456789abcdef: 2 });
    expect(loadProgress(newId).edits.added).toEqual([{ term: 'Lactate', definition: 'Made without oxygen' }]);
    expect(loadProgress(oldId).mastery).toEqual({});
    expect(loadProgress(oldId).edits.added ?? []).toEqual([]);
  });

  it('retries a failed grading operation as grading, without regenerating or erasing answers', async () => {
    const { calls } = installFetch({ failGradeTimes: 1 });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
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

  it('restores a saved exercise, and New set has no Clear history to wipe it (#216)', async () => {
    const { calls } = installFetch();
    seedExerciseSession();

    render(<App />);
    expect(await screen.findByText(/Restored your last exercise/)).toBeTruthy();
    expect((await screen.findByLabelText('Blank 1')) as HTMLInputElement).toMatchObject({ value: 'mitochondria' });
    expect(screen.queryByLabelText('Your notes')).toBeNull();
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);

    // Nothing in Pick up, so nothing to clear; the open exercise stays saved.
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(screen.queryByRole('button', { name: 'Clear history' })).toBeNull();
    expect(loadSession()?.exercise).not.toBeNull();
  });

  it('restores the New set draft after reload while a set is open (#194)', async () => {
    installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Draft notes\n\nUnsent text that must survive.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    cleanup();
    render(<App />);
    expect(await screen.findByText(/Restored your last exercise/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe(
      '# Draft notes\n\nUnsent text that must survive.'
    );
  });

  it('keeps unfinished answers per set across switches, until Reset answers (#195)', async () => {
    installFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });

    // A second set starts blank; the first set's answer stays stored.
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');

    // Back to the sample: the unfinished answer is there again.
    const reopen = async (title: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'New set' }));
      const region = screen.getByRole('region', { name: 'Pick up' });
      const row = within(region).getAllByRole('button').find((b) => b.textContent?.includes(title));
      expect(row, `Pick up row ${title}`).toBeTruthy();
      fireEvent.click(row!);
      fireEvent.click(await screen.findByRole('button', { name: /^Fill in blanks/ }));
      expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    };
    await reopen('Cellular');
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('mitochondria');

    // Reset answers clears the stored copy too, so it stays cleared.
    fireEvent.click(screen.getByRole('button', { name: 'Reset answers' }));
    await reopen('Other notes');
    await reopen('Cellular');
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');
  });

  it('stored answers survive a reload, undoing a delete brings them back, and Delete all drops them (#195)', async () => {
    installFetch();
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Other notes\n\nVolcanoes erupt when pressure builds underground.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');

    const reopen = async (title: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'New set' }));
      const region = screen.getByRole('region', { name: 'Pick up' });
      const row = within(region).getAllByRole('button').find((b) => b.textContent?.includes(title));
      expect(row, `Pick up row ${title}`).toBeTruthy();
      fireEvent.click(row!);
      fireEvent.click(await screen.findByRole('button', { name: /^Fill in blanks/ }));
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

    // Type again, leave the set, delete it from the Library, then Undo:
    // the stored answers come back with the set.
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    await reopen('Other notes');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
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
    fireEvent.click(await screen.findByRole('button', { name: 'New set' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start sample' }));
    expect(((await screen.findByLabelText('Blank 1')) as HTMLInputElement).value).toBe('');
  });

  it('New set invalidates an in-flight generation response', async () => {
    const { pending } = installControlledFetch();
    seedExerciseSession();
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    // Regenerate only appears once the notes or difficulty differ from the quiz.
    expect(screen.queryByRole('button', { name: 'Regenerate' })).toBeNull();
    fireEvent.change(difficultySlider(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(pending.generate).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();

    await resolvePending(pending.generate[0], fakeResponse(makeGenerateResponse()));
    await waitFor(() => {
      expect(screen.queryByLabelText('Blank 1')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();
    });
  });

  it('New set invalidates an in-flight grading response', async () => {
    const { pending } = installControlledFetch();
    seedExerciseSession();
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    await waitFor(() => expect(pending.grade).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();

    await resolvePending(pending.grade[0], fakeResponse(makeGradeResponse()));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '1 of 2 correct' })).toBeNull();
      expect(screen.getByRole('heading', { name: 'Paste your notes. Get quizzed.' })).toBeTruthy();
    });
  });
});

describe('paste-first entry', () => {
  const pasteInto = (el: Element, text: string) =>
    fireEvent.paste(el, { clipboardData: { getData: () => text } });
  const LONG_PASTE = `${GENERATION_INPUT.sourceMarkdown}\n\nThe Krebs cycle runs in the matrix and feeds electrons forward.`;

  it('generates immediately when feedback is pasted into the empty box', async () => {
    const { calls } = installFetch();
    render(<App />);
    const textarea = screen.getByLabelText('Your notes');
    const pasted = LONG_PASTE.replace(/\n/g, '\r\n');
    pasteInto(textarea, pasted);

    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const generateCall = calls.find((c) => c.url === '/api/generate');
    expect(generateCall?.body.sourceMarkdown).toBe(LONG_PASTE);
    // Normalised newlines mean the fresh exercise is not flagged as edited.
    expect(screen.queryByText(/Notes or difficulty changed/)).toBeNull();
  });

  it('only fills the box for a short paste or when text is already there', () => {
    const { calls } = installFetch();
    render(<App />);
    const textarea = screen.getByLabelText('Your notes');
    pasteInto(textarea, 'just a few words');
    fireEvent.change(textarea, { target: { value: 'existing text' } });
    pasteInto(textarea, LONG_PASTE);
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
  });

  it('generates with Cmd/Ctrl+Enter from the editor', async () => {
    const { calls } = installFetch();
    render(<App />);
    const textarea = screen.getByLabelText('Your notes');
    fireEvent.change(textarea, { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(1);
  });
});

describe('first screen: files and recent quizzes', () => {
  const file = (name: string, text: string) => new File([text], name, { type: 'text/plain' });
  const chooseFile = (f: File) =>
    fireEvent.change(screen.getByLabelText('Notes file'), { target: { files: [f] } });

  it('starts a quiz from a chosen .md file, stripping a BOM and CRLF', async () => {
    const { calls } = installFetch();
    render(<App />);
    chooseFile(file('cells.md', '\uFEFF# Cells\r\n\r\nThe mitochondria makes glucose energy.'));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/generate')?.body).toEqual({
      sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.',
      difficulty: 45
    });
  });

  it('titles a heading-free file after its name (#227)', async () => {
    const { calls } = installFetch();
    render(<App />);
    chooseFile(file('Unit 4 Exam Notes.txt', 'The mitochondria makes glucose energy.'));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/generate')?.body).toEqual({
      sourceMarkdown: '# Unit 4 Exam Notes\n\nThe mitochondria makes glucose energy.',
      difficulty: 45
    });
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(within(screen.getByRole('region', { name: 'Pick up' })).getByRole('button', { name: /Unit 4 Exam Notes/ })).toBeTruthy();
  });

  it('starts a quiz from a dropped file', async () => {
    const { calls } = installFetch();
    render(<App />);
    const zone = screen.getByRole('region', { name: 'Add notes' });
    fireEvent.drop(zone, { dataTransfer: { files: [file('notes.txt', GENERATION_INPUT.sourceMarkdown)], types: ['Files'] } });
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(1);
  });

  it('keeps extracted file text in the draft when generation fails (#200)', async () => {
    installFetch({ failGenerateTimes: 1 });
    render(<App />);
    chooseFile(file('cells.md', '# Cells\n\nThe mitochondria makes glucose energy.'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    // Back on New set, the extracted notes are still there to edit or copy.
    const textarea = screen.getByLabelText('Your notes') as HTMLTextAreaElement;
    expect(textarea.value).toContain('mitochondria makes glucose');
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
  });

  it('restores the typed draft after a successful upload start (#200)', async () => {
    installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'My typed draft stays.' } });
    chooseFile(file('cells.md', '# Cells\n\nThe mitochondria makes glucose energy.'));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('My typed draft stays.');
  });

  it('a successful retry opens the set in the mode the failed attempt chose (#225)', async () => {
    const { calls } = installFetch({ failGenerateTimes: 1 });
    render(<App />);
    chooseFile(file('cells.md', '# Cells\n\nThe mitochondria makes glucose energy.'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2);
  });

  it('a retry reopens a Library set in its overview mode, not blanks (#225)', async () => {
    installFetch({ failGenerateTimes: 1 });
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.', difficulty: 45, blankCount: 2 }, Date.now()));
    render(<App />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Library' })).getByRole('button', { name: /^Cells/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Overview is the bare set address; blanks would carry the mode suffix.
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/set\/[0-9a-f]{8}$/));
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
    expect(screen.getByRole('button', { name: /^Fill in blanks/ })).toBeTruthy();
  });

  it('rejects unsupported and oversized files before any request', async () => {
    const { calls } = installFetch();
    render(<App />);
    chooseFile(file('lecture.pages', 'whatever'));
    expect((await screen.findByRole('alert')).textContent).toContain("lecture.pages isn't a .md, .txt, .pdf or .docx file");
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    chooseFile(file('huge.md', 'a '.repeat(60 * 1024)));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('the limit is 100 KB'));
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);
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
    fireEvent.change(difficultySlider(), { target: { value: '70' } });
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: GENERATION_INPUT.sourceMarkdown } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    fireEvent.change(await screen.findByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();

    // New set leaves the set open: resuming it keeps the typed answers without regenerating.
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    const pickUp = () => within(screen.getByRole('region', { name: 'Pick up' }));
    let card = pickUp().getByRole('button', { name: /Cells/ });
    expect(card.textContent).toContain('50%');
    expect(card.textContent).toContain('2 blanks');
    expect(card.textContent).toContain('Demanding');
    expect(card.querySelector('.lead-badge')?.className).toContain('is-mid');
    fireEvent.click(card);
    expect(((await screen.findByLabelText('Blank 1, correct')) as HTMLInputElement).value).toBe('mitochondria');
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(1);

    // On a later visit (nothing open) it is regenerated at the saved difficulty.
    cleanupAndRemount();
    fireEvent.change(difficultySlider(), { target: { value: '10' } });
    card = pickUp().getByRole('button', { name: /Cells/ });
    fireEvent.click(card);
    // A saved set reopens on its home.
    fireEvent.click(await screen.findByRole('button', { name: /^Fill in blanks/ }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const generates = calls.filter((c) => c.url === '/api/generate');
    expect(generates).toHaveLength(2);
    expect(generates[1].body).toEqual(GENERATION_INPUT);

    // Clear history empties Pick up only (#216): the set, its progress, the open set and the draft stay.
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'A draft in progress' } });
    const storedBefore = localStorage.getItem(RECENT_KEY);
    const progressKeys = Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.queryByRole('region', { name: 'Pick up' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Your notes'));
    expect(localStorage.getItem(RECENT_KEY)).toBe(storedBefore);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'))).toEqual(progressKeys);
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('A draft in progress');
    expect(loadSession()?.generationInput).toEqual(GENERATION_INPUT);
    expect(screen.getByText('Cleared Pick up. Your sets are still in the Library.')).toBeTruthy();

    // Undo brings the list back.
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(screen.getByRole('region', { name: 'Pick up' })).getByRole('button', { name: /Cells/ })).toBeTruthy();

    // Opening the still-open set again (here from the Library) brings it back too.
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(screen.queryByRole('region', { name: 'Pick up' })).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Library' })).getByRole('button', { name: /^Cells/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(within(screen.getByRole('region', { name: 'Pick up' })).getByRole('button', { name: /Cells/ })).toBeTruthy();

    // Cleared again, the set is still in the Library, and reappears in Pick up once opened again.
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    cleanup();
    clearSavedSession();
    history.replaceState(null, '', '/');
    render(<App />);
    expect(screen.queryByRole('region', { name: 'Pick up' })).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Library' })).getByRole('button', { name: /^Cells/ }));
    expect(await screen.findByRole('button', { name: /^Fill in blanks/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(within(screen.getByRole('region', { name: 'Pick up' })).getByRole('button', { name: /Cells/ })).toBeTruthy();
  });

  it('deleting the open set closes it, so a reload does not resurrect it (#230)', async () => {
    installFetch();
    seedExerciseSession();
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: GENERATION_INPUT.sourceMarkdown, difficulty: 70, blankCount: 2 }, 1));
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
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
    render(<App />);
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
    // The open set is closed first; only then does Undo mean anything.
    await waitFor(() => expect(loadSession()?.exercise ?? null).toBeNull());
    expect(loadSession()?.generationInput ?? null).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadSession()?.exercise).toBeTruthy());
    expect(loadSession()?.generationInput).toEqual(GENERATION_INPUT);
    expect(loadSession()?.answers).toEqual({ BL000001: 'mitochondria', BL000002: '' });
    expect(within(screen.getByRole('region', { name: 'Library' })).getByRole('button', { name: /^Cells/ })).toBeTruthy();
    // And a reload reopens the restored exercise with its answers.
    cleanup();
    history.replaceState(null, '', '/');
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
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    expect(loadRecent().map((r) => r.title).sort()).toEqual(['Cells', 'Tab A notes']);

    // Another tab's save shows up here without a reload.
    saveRecent(upsertRecent(loadRecent(), { sourceMarkdown: '# Tab A again\n\nMore notes.', difficulty: 45, blankCount: 1 }, Date.now() + 1));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    const pickUp = within(screen.getByRole('region', { name: 'Pick up' }));
    expect(pickUp.getByRole('button', { name: /Tab A again/ })).toBeTruthy();
    expect(pickUp.getByRole('button', { name: /Tab A notes/ })).toBeTruthy();
    expect(pickUp.getByRole('button', { name: /Cells/ })).toBeTruthy();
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
      fireEvent.click(screen.getByRole('button', { name: 'New set' }));
      fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate').length).toBeGreaterThan(0));
      expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    };
    await create('# First\n\nThe mitochondria makes glucose energy.');
    await create('# Second\n\nThe mitochondria makes glucose energy.');
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    let pickUp = within(screen.getByRole('region', { name: 'Pick up' }));
    expect(pickUp.getByRole('button', { name: /First/ })).toBeTruthy();
    expect(pickUp.getByRole('button', { name: /Second/ })).toBeTruthy();
    expect(localStorage.getItem(RECENT_KEY)).toBeNull();

    setItem.mockRestore();
    await create('# Third\n\nThe mitochondria makes glucose energy.');
    expect(loadRecent().map((r) => r.title).sort()).toEqual(['First', 'Second', 'Third']);
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    pickUp = within(screen.getByRole('region', { name: 'Pick up' }));
    expect(pickUp.getByRole('button', { name: /First/ })).toBeTruthy();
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
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const titles = loadRecent().map((r) => r.title);
    expect(titles).toHaveLength(51);
    expect(titles).toContain('Set 0');
    expect(titles[0]).toBe('Cells');
    // Pick up stays short; the full list is one click away.
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
    expect(screen.getByRole('button', { name: 'All 51 sets' })).toBeTruthy();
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
    // The set stays open in memory, but nothing claims it was saved.
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    const banner = () => screen.queryAllByRole('alert').find((el) => el.textContent?.startsWith('Not saved'));
    expect(banner()?.textContent).toContain('Not saved: browser storage is full.');
    expect(loadRecent()).toEqual([]);
    expect(within(banner()!).getByRole('button', { name: 'Export backup' })).toBeTruthy();

    // Still full: Retry keeps the banner.
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Retry' }));
    expect(banner()?.textContent).toContain('Still not saved.');

    // Manage Library opens the Library with the unsaved set listed; the banner stays.
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Manage Library' }));
    expect(screen.getByRole('heading', { name: 'Library' })).toBeTruthy();
    expect(banner()).toBeTruthy();

    setItem.mockRestore();
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Retry' }));
    expect(banner()).toBeUndefined();
    expect(loadRecent().map((r) => r.title)).toEqual(['Cells']);
    expect(loadSession()?.generationInput?.sourceMarkdown).toBe(GENERATION_INPUT.sourceMarkdown);
    expect(screen.getByText('Saved.')).toBeTruthy();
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
    expect(await screen.findByText(/the browser blocked storage\./)).toBeTruthy();

    setItem.mockRestore();
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);
    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(loadRecent()[0]?.score).toEqual({ correct: 1, total: 2 });
  });
});

describe('sidebar', () => {
  it('closes and reopens, keeps focus on the toggle, and remembers the choice', () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    const open = screen.getByRole('button', { name: 'Open sidebar' });
    expect(document.activeElement).toBe(open);
    expect(screen.getByRole('heading', { level: 1, name: 'BlankLearn' })).toBeTruthy();
    expect(localStorage.getItem('blanklearn:rail')).toBe('closed');

    unmount();
    render(<App />);
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close sidebar' }));
    expect(localStorage.getItem('blanklearn:rail')).toBeNull();
  });
});

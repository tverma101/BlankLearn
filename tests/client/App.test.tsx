// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { loadSession, saveSession } from '../../src/client/storage';
import { GENERATION_INPUT, makeGenerateResponse } from './fixtures';

type RecordedCall = { url: string; method: string; body: any };

function fakeResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  } as Response;
}

const EXPECTED: Record<string, string> = { BL000001: 'mitochondria', BL000002: 'glucose' };

function installFetch(options: { failGenerate?: boolean } = {}) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url === '/api/health') return fakeResponse({ status: 'ok', algorithmVersion: 'test' });
    if (url === '/api/generate') {
      if (options.failGenerate) {
        return fakeResponse(
          { type: 'about:blank', title: 'Validation failed', status: 400, code: 'VALIDATION_ERROR', detail: 'Too little text to blank safely.' },
          400
        );
      }
      return fakeResponse(makeGenerateResponse());
    }
    if (url === '/api/grade') {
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

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('BlankLearn App flow', () => {
  it('runs paste → difficulty → generate → type → check → retry incorrect → perfect score', async () => {
    const { calls } = installFetch();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(<App />);
    expect(screen.getByRole('heading', { name: 'Paste feedback. Retrieve it from memory.' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load biology sample' }));
    const textarea = screen.getByLabelText('Paste Markdown or LaTeX tutor feedback') as HTMLTextAreaElement;
    expect(textarea.value).toContain('Cellular respiration');

    fireEvent.change(screen.getByLabelText(/Blank density/), { target: { value: '70' } });
    expect(screen.getByText('70 · Demanding')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Generate blanks' }));
    const blank1 = (await screen.findByLabelText('Blank 1')) as HTMLInputElement;
    const blank2 = (await screen.findByLabelText('Blank 2')) as HTMLInputElement;

    const generateCall = calls.find((c) => c.url === '/api/generate');
    expect(generateCall?.body).toEqual({ sourceMarkdown: textarea.value, difficulty: 70 });
    expect(document.querySelector('.cloze-document')?.textContent).not.toContain('⟦BL');

    fireEvent.change(blank1, { target: { value: 'mitochondria' } });
    fireEvent.change(blank2, { target: { value: 'oxygen' } });
    expect(screen.getByText('2 of 2 answered')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]);

    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();
    const gradedBlank1 = screen.getByLabelText('Blank 1, correct') as HTMLInputElement;
    const gradedBlank2 = screen.getByLabelText('Blank 2, incorrect') as HTMLInputElement;
    expect(gradedBlank1.disabled).toBe(true);
    expect(gradedBlank2.disabled).toBe(false);
    expect(gradedBlank2.getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-blank-id="BL000002"] .blank-expected')?.textContent).toContain('glucose');

    const gradeCall = calls.find((c) => c.url === '/api/grade');
    expect(gradeCall?.body.generationInput).toEqual({ sourceMarkdown: textarea.value, difficulty: 70 });
    expect(gradeCall?.body.exerciseId).toBe('exercise-test-1');
    expect(gradeCall?.body.answers).toEqual([
      { blankId: 'BL000001', value: 'mitochondria' },
      { blankId: 'BL000002', value: 'oxygen' }
    ]);

    // Word-bank chip and metadata hint are available after grading.
    expect(screen.getByRole('button', { name: /Place .*glucose.* in blank 2/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal first-letter hint for blank 1' }));
    expect(screen.getByText(/starts with/)).toBeTruthy();

    // Persisted for a refresh, with the exact grading input intact.
    const saved = loadSession();
    expect(saved?.exercise?.exerciseId).toBe('exercise-test-1');
    expect(saved?.generationInput).toEqual({ sourceMarkdown: textarea.value, difficulty: 70 });
    expect(saved?.grade?.score.correct).toBe(1);

    // Retry incorrect: missed blank clears and unlocks; correct stays locked.
    fireEvent.click(screen.getAllByRole('button', { name: /Retry incorrect/ })[0]);
    await waitFor(() => {
      const retryBlank = screen.getByLabelText('Blank 2') as HTMLInputElement;
      expect(retryBlank.value).toBe('');
      expect(retryBlank.disabled).toBe(false);
    });
    expect((screen.getByLabelText('Blank 1, correct') as HTMLInputElement).value).toBe('mitochondria');
    expect(screen.getByText(/Retrying 1 missed blank/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'glucose' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Check again' })[0]);
    expect(await screen.findByRole('heading', { name: '2 of 2 correct' })).toBeTruthy();

    // Anki copy now carries graded answers.
    fireEvent.click(screen.getByRole('button', { name: 'Copy Anki cloze' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('{{c1::mitochondria}}');
    expect(writeText.mock.calls[0][0]).toContain('{{c2::glucose}}');

    // Editing the feedback afterwards flags the exercise as stale, not silently mismatched.
    fireEvent.change(textarea, { target: { value: `${textarea.value}\nExtra line.` } });
    expect(screen.getByText(/Feedback edited/)).toBeTruthy();
  });

  it('shows a server error alert and keeps the pasted text', async () => {
    installFetch({ failGenerate: true });
    render(<App />);
    const textarea = screen.getByLabelText('Paste Markdown or LaTeX tutor feedback') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '# Notes\n\nPhotosynthesis makes glucose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate blanks' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Too little text to blank safely.');
    expect(textarea.value).toContain('Photosynthesis');
    expect(screen.queryByLabelText('Blank 1')).toBeNull();
  });

  it('restores a saved exercise and clears everything on Clear all', async () => {
    const { calls } = installFetch();
    saveSession({
      sourceMarkdown: GENERATION_INPUT.sourceMarkdown,
      difficulty: 70,
      generationInput: GENERATION_INPUT,
      exercise: makeGenerateResponse(),
      answers: { BL000001: 'mitochondria', BL000002: '' },
      grade: null,
      retryBlankIds: []
    });

    render(<App />);
    expect(await screen.findByText(/Restored your last exercise/)).toBeTruthy();
    expect((await screen.findByLabelText('Blank 1')) as HTMLInputElement).toMatchObject({ value: 'mitochondria' });
    expect(calls.some((c) => c.url === '/api/generate')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Paste feedback. Retrieve it from memory.' })).toBeTruthy();
    });
    expect((screen.getByLabelText('Paste Markdown or LaTeX tutor feedback') as HTMLTextAreaElement).value).toBe('');
    await waitFor(() => expect(loadSession()).toBeNull());
  });
});

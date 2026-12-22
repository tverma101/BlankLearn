// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PracticeTest from '../../src/client/components/PracticeTest';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { extractCards, type StudyCard } from '../../src/core/facts';
import { buildTest, gradeTest } from '../../src/core/study';
import type { TestRequest } from '../../src/client/api';
import { openSettings } from './playing';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

/** Answers /api/test and /api/test/grade with the real core functions. */
function installFetch(cards: StudyCard[] = CARDS) {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      if (url === '/api/test') return fakeResponse(buildTest(cards, body.config, body.seed));
      if (url === '/api/test/grade') return fakeResponse(gradeTest(cards, body.config, body.seed, body.answers));
      return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
    })
  );
  return calls;
}

/** Leaves only the given question types switched on in the settings. */
function onlyTypes(...keep: string[]) {
  openSettings();
  for (const label of ['Written', 'Multiple choice', 'True / false', 'Matching']) {
    const button = screen.getByRole('button', { name: label });
    const on = button.getAttribute('aria-pressed') === 'true';
    if (on !== keep.includes(label)) fireEvent.click(button);
  }
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(cleanup);

describe('practice test submit', () => {
  it.each(['notes', 'card edits'] as const)('keeps an unfinished paper after %s change without recording outdated progress', async (changed) => {
    const calls = installFetch();
    const onGraded = vi.fn();
    const request: TestRequest = { sourceMarkdown: NOTES, config: { count: 1, types: ['written'], answerWith: 'term' }, seed: 'draft' };
    const paper = buildTest(CARDS, request.config, request.seed);
    const answers = { [paper.questions[0]!.id]: 'my existing answer' };
    const source = changed === 'notes'
      ? { sourceMarkdown: NOTES + '\nAn extra study topic.' }
      : { sourceMarkdown: NOTES, edits: { deleted: [CARDS[0]!.id] } };
    render(<PracticeTest source={source} cardCount={CARDS.length} draft={{ request, paper, answers }} onGraded={onGraded} />);

    expect(screen.getByText(/Your set changed after you started this test/)).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('my existing answer');
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(calls.find((call) => call.url === '/api/test/grade')?.body).toMatchObject({ sourceMarkdown: NOTES, answers });
    expect(onGraded).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retake missed' })).toBeNull();
  });

  it('discards the paper and the saved draft so a test that will not grade can be abandoned', async () => {
    installFetch();
    const onDraftChange = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} onDraftChange={onDraftChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Discard test' }));
    expect(screen.getByRole('button', { name: 'Ready' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hand in' })).toBeNull();
    expect(onDraftChange).toHaveBeenLastCalledWith(null);
  });

  it('cannot discard while the grade is still being checked', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: string }) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(init.body) : undefined;
        if (url === '/api/test') return fakeResponse(buildTest(CARDS, body.config, body.seed));
        if (url === '/api/test/grade') {
          await gate;
          return fakeResponse(gradeTest(CARDS, body.config, body.seed, body.answers));
        }
        return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      })
    );
    const onGraded = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={onGraded} />);
    onlyTypes('Written');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    fireEvent.change(screen.getAllByRole('textbox')[0]!, { target: { value: 'something' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    });
    // Checking is in flight: Discard must wait, or the landing grade would
    // record an attempt for a test the learner threw away.
    openSettings();
    expect((screen.getByRole('button', { name: 'Discard test' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
    });
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(onGraded).toHaveBeenCalledTimes(1);
  });

  it('locks every answer while the submitted snapshot is being graded', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (String(input) === '/api/test/grade') {
        sent.push(body.answers);
        await gate;
        return fakeResponse(gradeTest(CARDS, body.config, body.seed, body.answers));
      }
      return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
    }));
    const request: TestRequest = { sourceMarkdown: NOTES, config: { count: Math.min(20, CARDS.length), types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' }, seed: 'lock-answers' };
    const paper = buildTest(CARDS, request.config, request.seed);
    const onGraded = vi.fn();
    const onDraftChange = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} draft={{ request, paper, answers: {} }} onGraded={onGraded} onDraftChange={onDraftChange} />);
    const input = screen.getAllByRole('textbox')[0] as HTMLInputElement;
    const radio = screen.getAllByRole('radio')[0] as HTMLButtonElement;
    const group = radio.closest('[role="radiogroup"]')!;
    const alternate = group.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]!;
    const match = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    fireEvent.change(input, { target: { value: 'original answer' } });
    fireEvent.click(radio);
    fireEvent.change(match, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
    const snapshot = onDraftChange.mock.calls.at(-1)![0].answers;
    expect(sent).toEqual([snapshot]);
    // Even queued/synthetic change events cannot mutate the graded snapshot.
    fireEvent.change(input, { target: { value: 'late answer' } });
    fireEvent.click(alternate);
    fireEvent.keyDown(radio, { key: 'ArrowRight' });
    fireEvent.change(match, { target: { value: '1' } });
    expect(onDraftChange.mock.calls.at(-1)![0].answers).toEqual(snapshot);
    expect(input.readOnly).toBe(true);
    expect(alternate.disabled).toBe(true);
    expect(match.disabled).toBe(true);
    await act(async () => { release(); });
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(input.value).toBe('original answer');
    expect(radio.getAttribute('aria-checked')).toBe('true');
    expect(match.value).toBe('0');
    expect(onGraded).toHaveBeenCalledTimes(1);
    expect(onDraftChange).toHaveBeenLastCalledWith(null);
  });

  it('unlocks answers after a failed grade so the learner can retry', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      sent.push(body.answers);
      return sent.length === 1 ? fakeResponse({ code: 'FAILED', message: 'Could not grade' }, 500)
        : fakeResponse(gradeTest(CARDS, body.config, body.seed, body.answers));
    }));
    const request: TestRequest = { sourceMarkdown: NOTES, config: { count: 1, types: ['written'], answerWith: 'term' }, seed: 'retry-answers' };
    const paper = buildTest(CARDS, request.config, request.seed);
    const id = paper.questions[0]!.id;
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} draft={{ request, paper, answers: { [id]: 'first choice' } }} onGraded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    await screen.findByRole('alert');
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.readOnly).toBe(false);
    fireEvent.change(input, { target: { value: 'second choice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(sent).toEqual([{ [id]: 'first choice' }, { [id]: 'second choice' }]);
  });

  it('makes a question radios one tab stop; arrows move and pick', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const first = (await screen.findAllByRole('radio'))[0]!;
    const group = first.closest('[role="radiogroup"]')!;
    const radios = [...group.querySelectorAll('[role="radio"]')];
    expect(radios.map((r) => (r as HTMLElement).tabIndex)).toEqual([0, ...radios.slice(1).map(() => -1)]);
    (radios[0] as HTMLElement).focus();
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true');
    expect((radios[1] as HTMLElement).tabIndex).toBe(0);
  });

  it('moves focus to the paper on start and back to Ready on discard', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('region', { name: 'Practice test' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Practice test' })));
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Discard test' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ready' })));
  });

  it('moves focus to the result when the paper is graded', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    });
    const result = await screen.findByLabelText('Test result');
    expect(document.activeElement).toBe(result);
  });
  it('asks before grading a paper with blanks, and Keep working returns to the first blank', async () => {
    const calls = installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    onlyTypes('Written');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0]!, { target: { value: 'something' } });

    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    expect(screen.getByRole('alert').textContent).toBe(`${inputs.length - 1} unanswered`);
    expect(calls.some((c) => c.url === '/api/test/grade')).toBe(false);
    const keep = screen.getByRole('button', { name: 'Keep working' });
    expect(document.activeElement).toBe(keep);

    fireEvent.click(keep);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(inputs[1]);
    expect(screen.getByRole('button', { name: 'Hand in' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    });
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/test/grade')).toHaveLength(1);
  });

  it('drops the question once every blank is filled, so clearing one later does not raise it again', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    onlyTypes('Written');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    const inputs = screen.getAllByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    for (const input of inputs) fireEvent.change(input, { target: { value: 'x' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(inputs[0]!, { target: { value: '' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Hand in' })).toBeTruthy();
  });

  it('submits a fully answered paper at once', async () => {
    const calls = installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    onlyTypes('Written');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    for (const input of screen.getAllByRole('textbox')) fireEvent.change(input, { target: { value: 'x' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    });
    expect(screen.queryByRole('button', { name: 'Hand in anyway' })).toBeNull();
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/test/grade')).toHaveLength(1);
  });
});

describe('practice test matching availability', () => {
  it('turns Matching off with a reason when the set cannot build a matching question', async () => {
    const two = CARDS.slice(0, 2);
    const calls = installFetch(two);
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={2} matchingCues={2} onGraded={() => {}} />);
    openSettings();
    const matching = screen.getByRole('button', { name: 'Matching' }) as HTMLButtonElement;
    expect(matching.disabled).toBe(true);
    expect(matching.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Matching needs at least 3 cards. This set has 2.')).toBeTruthy();
    expect(matching.getAttribute('aria-describedby')).toBe('test-matching-note');

    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    expect(calls.find((c) => c.url === '/api/test')?.body.config.types).not.toContain('matching');
    expect(screen.queryByLabelText('Test warnings')).toBeNull();
  });

  it('says when only some cards have different answers', () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={4} matchingCues={2} onGraded={() => {}} />);
    openSettings();
    expect(screen.getByText('Matching needs at least 3 cards. This set has 2 different ones.')).toBeTruthy();
    cleanup();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={3} matchingCues={1} onGraded={() => {}} />);
    openSettings();
    expect(screen.getByText('Matching needs at least 3 cards. This set has 1 different one.')).toBeTruthy();
  });

  it('shows the server fallback when matching could not be built', async () => {
    // If the client's count ever disagrees with the server (or a retake has
    // too few cards), the paper's own warning is the final word.
    installFetch(CARDS.slice(0, 2));
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={2} matchingCues={3} onGraded={() => {}} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const banner = await screen.findByLabelText('Test warnings');
    expect(banner.textContent).toBe('Matching unavailable: 2 written questions used instead.');
    expect(banner.getAttribute('role')).toBe('status');
  });

  it('names original multiple-choice questions when matching is unavailable', async () => {
    const dependent: StudyCard[] = [1, 2, 3].map((i) => ({ id: `quiz-${i}`, kind: 'definition', term: `Which of the following lengths is shortest in group ${i}?`, definition: `${i} cm`, context: '', line: i, quiz: { choices: [`${i} cm`, `${i+5} cm`], answer: 0, why: 'Compare the original choices.' } }));
    installFetch(dependent);
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={3} matchingCues={3} onGraded={() => {}} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const banner = await screen.findByLabelText('Test warnings');
    expect(banner.textContent).toBe('Matching unavailable: 3 multiple-choice questions used instead.');
    expect(screen.getAllByRole('radiogroup')).toHaveLength(3);
  });

  it('shows a matching shortfall at the top of the paper', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: '10' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const banner = await screen.findByLabelText('Test warnings');
    const groups = Math.floor(CARDS.length / 3);
    expect(banner.textContent).toBe(`Built ${groups} matching groups instead of 10: not enough cards.`);
    expect(document.querySelectorAll('.match-prompts')).toHaveLength(groups);
  });
});

describe('practice test matching answers', () => {
  it('stops a matching letter being picked for two prompts at once', async () => {
    installFetch();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });
    const first = screen.getAllByLabelText('Answer for item 1')[0] as HTMLSelectElement;
    const second = screen.getAllByLabelText('Answer for item 2')[0] as HTMLSelectElement;
    fireEvent.change(first, { target: { value: '0' } });
    const taken = second.querySelector<HTMLOptionElement>('option[value="0"]');
    expect(taken?.disabled).toBe(true);
    // The prompt already holding that letter keeps it available.
    expect(first.querySelector<HTMLOptionElement>('option[value="0"]')?.disabled).toBe(false);
  });
});

describe('practice test retake', () => {
  it('retakes only the mismatched card from a partly wrong matching group', async () => {
    const calls = installFetch();
    const onGraded = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={onGraded} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });

    // Rebuild the same paper to know each right option.
    const sent = calls.find((c) => c.url === '/api/test')!.body;
    const questions = buildTest(CARDS, sent.config, sent.seed).questions.filter((q) => q.type === 'matching');
    expect(questions.length).toBeGreaterThan(1);
    let wrongCard = '';
    document.querySelectorAll('.match-prompts').forEach((list, qi) => {
      const q = questions[qi]!;
      if (q.type !== 'matching') return;
      const right = q.prompts.map((prompt) => CARDS.find((c) => c.definition === prompt)!);
      const picks = right.map((card) => q.options.indexOf(card.term));
      if (qi === 0) {
        wrongCard = right[0]!.id;
        picks[0] = picks[1]!; // one wrong pair; the other two stay right
      }
      list.querySelectorAll('select').forEach((select, i) => fireEvent.change(select, { target: { value: String(picks[i]) } }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    });
    await screen.findByLabelText('Test result');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retake missed' }));
    });
    const retake = calls.filter((c) => c.url === '/api/test').at(-1)!.body;
    expect(retake.cardIds).toEqual([wrongCard]);
  });

  it('credits the answered pairs of a half-done matching group instead of sending it as unanswered', async () => {
    const calls = installFetch();
    const onGraded = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={onGraded} />);
    onlyTypes('Matching');
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    await screen.findByRole('button', { name: 'Hand in' });

    const sent = calls.find((c) => c.url === '/api/test')!.body;
    const q = buildTest(CARDS, sent.config, sent.seed).questions.find((x) => x.type === 'matching')!;
    const right = q.type === 'matching' ? q.prompts.map((prompt) => CARDS.find((c) => c.definition === prompt)!) : [];
    const picks = right.map((card) => q.options.indexOf(card.term));
    const firstSelect = document.querySelectorAll('.match-prompts')[0]!.querySelectorAll('select')[0]!;
    fireEvent.change(firstSelect, { target: { value: String(picks[0]) } });

    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in anyway' }));
    await screen.findByLabelText('Test result');

    // The answered pair goes to the server in the array (blanks stay -1), so
    // the server credits it and only the blank pairs are missed.
    const gradeBody = calls.find((c) => c.url === '/api/test/grade')!.body;
    expect(gradeBody.answers[q.id]).toEqual(picks.map((p, i) => (i === 0 ? p : -1)));
    const graded = onGraded.mock.calls[0]![0];
    const result = graded.results.find((r: { id: string }) => r.id === q.id);
    expect(result.cardResults[0].correct).toBe(true);
    expect(result.cardResults.slice(1).every((r: { correct: boolean }) => !r.correct)).toBe(true);
    expect(result.correct).toBe(false);
  });
});

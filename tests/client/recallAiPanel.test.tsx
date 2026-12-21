// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Recall from '../../src/client/components/Recall';
import { StudyMode } from '../../src/client/components/StudySet';
import * as recallAi from '../../src/client/ai/recall';
import type { AiSettings } from '../../src/client/ai/connections';
import type { SetProgress } from '../../src/client/studyStore';
import type { StudyCard } from '../../src/core/facts';
import { startMockAiServer, type MockAiServer } from '../e2e/mock-ai-server';

const CARDS: StudyCard[] = [
  {
    id: 'card_1111111111111111',
    kind: 'definition',
    term: 'Mitochondria',
    definition: 'Release energy through the electron transport chain.',
    context: 'Mitochondria release energy.',
    line: 1
  },
  {
    id: 'card_2222222222222222',
    kind: 'definition',
    term: 'ATP',
    definition: 'The energy currency of the cell.',
    context: 'ATP carries energy.',
    line: 2
  }
];
const NOTES = 'Mitochondria release energy through the electron transport chain. ATP carries that energy.';

const ai = (baseUrl: string, model: string): AiSettings => ({
  connections: [
    {
      id: 'local',
      type: 'custom',
      name: 'Local',
      baseUrl,
      picked: [model],
      defaultModel: model,
      models: [],
      fetchedAt: null,
      disabled: false,
      test: null
    }
  ],
  active: { connectionId: 'local', model }
});

let mock: MockAiServer | null = null;
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await mock?.close();
  mock = null;
});

function setup(aiSettings?: AiSettings, text = 'Mitochondria release energy. ATP carries it.') {
  const checked = vi.fn();
  render(
    <Recall
      title="Cells"
      notes={NOTES}
      cards={CARDS}
      best={null}
      onChecked={checked}
      onStudyMissed={() => undefined}
      ai={aiSettings}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Skip to writing from memory' }));
  fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: text } });
  return checked;
}

describe('Recall optional AI accuracy check', () => {
  it('keeps the local check and records it as local when no AI is configured', () => {
    const checked = setup();
    expect(screen.queryByRole('button', { name: 'Check with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    expect(checked).toHaveBeenCalledWith({ recalled: CARDS.map((c) => c.id), missed: [] }, 'local');
  });

  it('shows the exact write-up prefix an AI check sends', async () => {
    mock = await startMockAiServer();
    const text = `${'cell '.repeat(1_200)}TAILMARKER`;
    setup(ai(mock.baseUrl, 'mock-recall'), text);
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    expect(screen.getByText(/Your write-up: 1200 of 1201 words/)).toBeTruthy();
    expect(screen.getByText(/the check reads the first 6000 characters/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    await screen.findByRole('region', { name: 'AI accuracy check verdicts' });
    const sent = mock.requests.filter((request) => request.url === '/v1/chat/completions');
    expect(sent).toHaveLength(1);
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain('cell cell');
    expect(body).not.toContain('TAILMARKER');
  });

  it('sends nothing before the click, then records only after confirmation and overrides', async () => {
    mock = await startMockAiServer();
    const checked = setup(ai(mock.baseUrl, 'mock-recall'));
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    expect(screen.getByRole('heading', { name: 'Send an AI accuracy check?' })).toBeTruthy();
    expect(screen.getByText(/Notes for Cells:/)).toBeTruthy();
    expect(mock.requests).toHaveLength(0);
    expect(checked).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(await screen.findByRole('region', { name: 'AI accuracy check verdicts' })).toBeTruthy();
    expect(checked).not.toHaveBeenCalled();
    expect(screen.getByText('Says ATP is made, but not where the energy comes from.')).toBeTruthy();

    // Strict by default: the partial card is not recalled until the learner overrides it.
    fireEvent.change(screen.getByLabelText('AI verdict for ATP'), { target: { value: 'accurate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and record' }));
    expect(checked).toHaveBeenCalledTimes(1);
    expect(checked).toHaveBeenCalledWith({ recalled: CARDS.map((c) => c.id), missed: [] }, 'ai');
    expect(document.querySelector('.recall .display-num')?.textContent).toBe('2 / 2');
  });

  it('keeps the local result and records nothing until the learner uses it after malformed output', async () => {
    mock = await startMockAiServer();
    const checked = setup(ai(mock.baseUrl, 'mock-recall-bad'));
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing was recorded');
    expect(checked).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Use my local result' }));
    expect(checked).toHaveBeenCalledWith({ recalled: CARDS.map((c) => c.id), missed: [] }, 'local');
  });

  it('saves an AI-assisted attempt only after confirmation, and marks its check source', async () => {
    mock = await startMockAiServer();
    let progress: SetProgress = {
      starred: [],
      known: [],
      learning: [],
      mastery: {},
      testBest: null,
      matchBest: null,
      cardCount: CARDS.length,
      edits: {},
      review: {},
      attempts: []
    };
    const updateProgress = vi.fn((change: (p: SetProgress) => SetProgress) => {
      progress = change(progress);
    });
    render(
      <StudyMode
        mode="recall"
        title="Cells"
        difficulty={45}
        ai={ai(mock.baseUrl, 'mock-recall')}
        study={{
          setId: 'abababab',
          source: { sourceMarkdown: NOTES },
          cards: CARDS,
          cardsError: null,
          progress,
          updateProgress,
          waitForCards: async () => CARDS,
          reload: () => undefined
        }}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Skip to writing from memory' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), {
      target: { value: 'Mitochondria release energy. ATP carries it.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    await screen.findByRole('region', { name: 'AI accuracy check verdicts' });
    expect(progress.attempts).toHaveLength(0);
    expect(progress.review).toEqual({});
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and record' }));
    expect(progress.attempts).toHaveLength(1);
    expect(progress.attempts[0]).toMatchObject({ mode: 'recall', correct: 1, total: 2, check: 'ai' });
    expect(Object.keys(progress.review).sort()).toEqual([...CARDS.map((c) => c.id)].sort());
  });

  it('aborts an AI check when leaving Recall', () => {
    const pending = vi.spyOn(recallAi, 'checkRecallWithAi').mockImplementation(() => new Promise(() => undefined));
    const checked = setup(ai('http://localhost:1234', 'mock-delay'));
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    const signal = pending.mock.calls[0]?.[0].signal;
    expect(signal?.aborted).toBe(false);
    cleanup();
    expect(signal?.aborted).toBe(true);
    expect(checked).not.toHaveBeenCalled();
  });

  it('keeps a new recall check running when a stopped check answers late', async () => {
    let resolveOld!: (verdicts: recallAi.CardVerdict[]) => void;
    const pending = vi.spyOn(recallAi, 'checkRecallWithAi')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockImplementationOnce(() => new Promise(() => undefined));
    const checked = setup(ai('http://localhost:1234', 'mock-delay'));
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop checking' }));
    // Either the cancellation notice or an immediately editable write-up can resume writing.
    const keepWriting = screen.queryByRole('button', { name: 'Keep writing' });
    if (keepWriting) fireEvent.click(keepWriting);
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'A new write-up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    const newSignal = pending.mock.calls[1]?.[0].signal;
    await act(async () => resolveOld(CARDS.map(c => ({ cardId: c.id, verdict: 'accurate', evidence: 'Old write-up' }))));
    expect(screen.queryByRole('region', { name: 'AI accuracy check verdicts' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop checking' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop checking' }));
    expect(newSignal?.aborted).toBe(true);
    expect(checked).not.toHaveBeenCalled();
  });

  it('records nothing when the learner stops a running AI check', async () => {
    mock = await startMockAiServer();
    const checked = setup(ai(mock.baseUrl, 'mock-delay'));
    fireEvent.click(screen.getByRole('button', { name: 'Check with AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop checking' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('cancelled'));
    expect(checked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }));
    expect(screen.getByLabelText('Everything you remember')).toBeTruthy();
    expect(checked).not.toHaveBeenCalled();
  });
});

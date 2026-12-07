// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import Match from '../../src/client/components/Match';
import { loadProgress } from '../../src/client/studyStore';
import { recentIdFor } from '../../src/client/recent';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { extractCards } from '../../src/core/facts';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../../src/core/study';
import { makeGenerateResponse } from './fixtures';

/** Saved notes (the sample itself is never saved). */
const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

/** A fetch that answers the study endpoints with the real core functions. */
function installStudyFetch() {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      const cardsFor = () => {
        const all = extractCards(body.sourceMarkdown);
        return body.cardIds ? all.filter((c) => body.cardIds.includes(c.id)) : all;
      };
      switch (url) {
        case '/api/health':
          return fakeResponse({ status: 'ok' });
        case '/api/generate':
          return fakeResponse(makeGenerateResponse());
        case '/api/cards':
          return fakeResponse({ cards: cardsFor() });
        case '/api/test':
          return fakeResponse(buildTest(cardsFor(), body.config, body.seed));
        case '/api/test/grade':
          return fakeResponse(gradeTest(cardsFor(), body.config, body.seed, body.answers));
        case '/api/learn/round':
          return fakeResponse(learnRound(cardsFor(), { mastery: body.mastery }, body.seed));
        case '/api/learn/answer':
          return fakeResponse(checkLearnAnswer(cardsFor(), { mastery: body.mastery }, body.cardId, body.type, body.response, body.override));
        default:
          return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      }
    })
  );
  return calls;
}

async function openSet() {
  render(<App />);
  fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: NOTES } });
  fireEvent.click(screen.getByRole('button', { name: 'Create quiz' }));
  await screen.findByLabelText('Blank 1');
}

const modeTab = (name: string) => within(screen.getByRole('navigation', { name: 'Study modes' })).getByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('study set page', () => {
  it('shows the set title, card count and all five modes, with notes active', async () => {
    installStudyFetch();
    await openSet();
    expect(screen.getByRole('heading', { level: 2, name: 'Cellular respiration feedback' })).toBeTruthy();
    expect(await screen.findByText(new RegExp(`${CARDS.length} cards`))).toBeTruthy();
    const tabs = within(screen.getByRole('navigation', { name: 'Study modes' })).getAllByRole('button');
    expect(tabs.map((t) => t.textContent)).toEqual(['Notes', 'Flashcards', 'Learn', 'Test', 'Match']);
    expect(modeTab('Notes').getAttribute('aria-current')).toBe('page');
  });

  it('flashcards: flip with space, sort with arrows, star, and keep progress per set', async () => {
    installStudyFetch();
    await openSet();
    fireEvent.click(modeTab('Flashcards'));
    const first = CARDS[0]!;
    const card = await screen.findByRole('button', { name: 'Flip card' });
    expect(card.textContent).toBe(first.term);
    expect(screen.getByText(`1 / ${CARDS.length}`)).toBeTruthy();

    fireEvent.keyDown(document.body, { key: ' ' });
    expect(screen.getByRole('button', { name: 'Show front' }).textContent).toContain(first.definition);

    fireEvent.keyDown(document.body, { key: 's' });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByText(`2 / ${CARDS.length}`)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });

    const progress = loadProgress(recentIdFor(NOTES));
    expect(progress.starred).toEqual([first.id]);
    expect(progress.known).toEqual([first.id]);
    expect(progress.learning).toEqual([CARDS[1]!.id]);

    // Undo puts the last card back.
    fireEvent.keyDown(document.body, { key: 'z' });
    expect(loadProgress(recentIdFor(NOTES)).learning).toEqual([]);

    // The card list sits under the flashcards with stars.
    expect(screen.getByRole('heading', { name: 'cards' })).toBeTruthy();
    expect(screen.getByRole('button', { name: `Star ${first.term}` }).getAttribute('aria-pressed')).toBe('true');
  });

  it('test: builds a paper with no answer key, grades it, and records the best score', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.click(modeTab('Test'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start test' }));
    expect(await screen.findByRole('button', { name: 'Submit' })).toBeTruthy();
    const paperCall = calls.find((c) => c.url === '/api/test');
    expect(paperCall?.body.sourceMarkdown).toBe(NOTES);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    });
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retake missed' })).toBeTruthy();
    expect(loadProgress(recentIdFor(NOTES)).testBest).toBe(0);
    expect(screen.getByText(/test best 0%/)).toBeTruthy();
  });

  it('learn: answers a choice question through the server and moves mastery', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.click(modeTab('Learn'));
    expect(await screen.findByText(/pick the term/)).toBeTruthy();
    const round = calls.find((c) => c.url === '/api/learn/round');
    expect(round).toBeTruthy();
    const prompt = document.getElementById('learn-prompt')?.textContent ?? '';
    const card = CARDS.find((c) => prompt.includes(c.definition.replace(/\\_\\_\\_\\_/g, '').replace(/\*\*/g, '').trim().slice(0, 12)))!;
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: new RegExp(card.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }));
    });
    expect(await screen.findByText('Right.')).toBeTruthy();
    expect(loadProgress(recentIdFor(NOTES)).mastery[card.id]).toBe(1);
  });

  it('library lists saved sets and deletes one after confirmation', async () => {
    installStudyFetch();
    await openSet();
    fireEvent.click(screen.getByRole('button', { name: /^Library/ }));
    expect(screen.getByRole('heading', { name: 'library' })).toBeTruthy();
    const library = screen.getByRole('region', { name: 'library' });
    expect(within(library).getByRole('button', { name: /^Cellular respiration feedback/ }).textContent).toContain(`${CARDS.length} cards`);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cellular respiration feedback' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cellular respiration feedback' }));
    const confirm = screen.getAllByRole('button', { name: 'Delete Cellular respiration feedback' });
    fireEvent.click(confirm[0]!);
    expect(screen.getByText(/Nothing saved yet/)).toBeTruthy();
  });
});

describe('match game', () => {
  it('clears right pairs, adds a second for a wrong pair, and reports the time', () => {
    const cards = CARDS.slice(0, 2);
    const onFinish = vi.fn();
    render(<Match cards={cards} best={null} onFinish={onFinish} random={() => 0.5} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const tile = (text: string) => screen.getAllByRole('button').find((b) => b.textContent === text)!;
    const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

    fireEvent.click(tile(a.term));
    fireEvent.click(tile(b.term));
    expect(screen.getByText(/\+1s/)).toBeTruthy();

    fireEvent.click(tile(a.term));
    fireEvent.click(screen.getAllByRole('button').find((x) => x.textContent?.startsWith(a.definition.slice(0, 8)))!);
    expect(screen.getByText('1 / 2 pairs · +1s')).toBeTruthy();
    fireEvent.click(tile(b.term));
    fireEvent.click(screen.getAllByRole('button').find((x) => !x.hasAttribute('disabled') && x !== tile(b.term))!);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0]![0]).toBeGreaterThanOrEqual(10);
    expect(screen.getByText('New best time.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import App from '../../src/client/App';
import ExamPlan from '../../src/client/components/ExamPlan';
import Flashcards from '../../src/client/components/Flashcards';
import { SetCardList, StudyMode } from '../../src/client/components/StudySet';
import type { StudySetState } from '../../src/client/useStudySet';
import Recall from '../../src/client/components/Recall';
import Match from '../../src/client/components/Match';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { today } from '../../src/client/progress';
import { loadRecent, saveRecent, upsertRecent } from '../../src/client/recent';
import { clearSavedSession } from '../../src/client/storage';
import { resetSaveHealth } from '../../src/client/saveHealth';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes';
import { applyCardEdits, droppedEditCounts, extractCards } from '../../src/core/facts';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../../src/core/study';
import { makeGenerateResponse, makeGradeResponse } from './fixtures';
import { occlusionMarkdown, saveMedia } from '../../src/client/media';
import { pickMore } from './moreMenu';
import { goStudy, goToMode, goToSet, goToSets, onCards, pickMore as pickSetMore } from './studyPage';
import { count, note, openSettings, setOption, setTimer } from './playing';

/** Saved notes (the sample itself is never saved). */
const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);

/** The random id the app gave the saved notes. */
function currentSetId(): string {
  const id = loadRecent().find((row) => row.sourceMarkdown === NOTES)?.id;
  if (!id) throw new Error('The test set has not been saved yet.');
  return id;
}

/** Save the notes first, so pre-seeded progress uses the id the app will reuse. */
function saveNotesSet(): string {
  const list = upsertRecent(loadRecent(), { sourceMarkdown: NOTES, difficulty: 45, blankCount: 2 }, Date.now());
  saveRecent(list);
  return list[0]!.id;
}

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

const plainTerm = (term: string) => term.replace(/\*\*/g, '');
let gradeFor: (body: any) => unknown = () => makeGradeResponse();

/** A fetch that answers the study endpoints with the real core functions. */
function installStudyFetch(options: { holdCards?: boolean; emptyGenerate?: boolean; holdLearnOverride?: boolean; holdTestGrade?: boolean; holdTestBuild?: boolean; holdFirstLearnAnswer?: boolean; learnSeed?: string } = {}) {
  const calls: Array<{ url: string; body: any }> = [];
  let releaseCards = () => {};
  const cardsGate = options.holdCards
    ? new Promise<void>((resolve) => {
        releaseCards = resolve;
      })
    : null;
  let releaseOverride = () => {};
  const overrideGate = options.holdLearnOverride ? new Promise<void>((resolve) => { releaseOverride = resolve; }) : null;
  let releaseBuild = () => {};
  const buildGate = options.holdTestBuild ? new Promise<void>((resolve) => { releaseBuild = resolve; }) : null;
  let releaseGrade = () => {};
  const gradeGate = options.holdTestGrade ? new Promise<void>((resolve) => { releaseGrade = resolve; }) : null;
  let releaseFirstAnswer = () => {};
  let firstAnswerSignal: AbortSignal | undefined;
  let firstAnswerHeld = false;
  const firstAnswerGate = options.holdFirstLearnAnswer ? new Promise<void>((resolve) => { releaseFirstAnswer = resolve; }) : null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string; signal?: AbortSignal }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      // A test can hold /api/cards open to prove another action waits for it.
      if (url === '/api/cards' && cardsGate) await cardsGate;
      const cardsFor = () => {
        const all = applyCardEdits(extractCards(body.sourceMarkdown), body.edits);
        return body.cardIds ? all.filter((c) => body.cardIds.includes(c.id)) : all;
      };
      if (url === '/api/cards' && cardsFor().length === 0) return fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422);
      switch (url) {
        case '/api/health':
          return fakeResponse({ status: 'ok' });
        case '/api/generate':
          if (options.emptyGenerate || (body.overrides?.exclude?.length ?? 0) >= 2) {
            return fakeResponse(
              { type: 'about:blank', title: 'Nothing to blank', status: 422, code: 'NO_ELIGIBLE_CANDIDATES', detail: 'No safe blanks.' },
              422
            );
          }
          return fakeResponse(makeGenerateResponse());
        case '/api/grade':
          return fakeResponse(gradeFor(body));
        case '/api/cards': {
          const droppedEdits = droppedEditCounts(extractCards(body.sourceMarkdown), body.edits);
          return fakeResponse(
            droppedEdits.changed || droppedEdits.added ? { cards: cardsFor(), droppedEdits } : { cards: cardsFor() }
          );
        }
        case '/api/test':
          if (buildGate) await buildGate;
          return fakeResponse(buildTest(cardsFor(), body.config, body.seed));
        case '/api/test/grade':
          if (gradeGate) await gradeGate;
          return fakeResponse(gradeTest(cardsFor(), body.config, body.seed, body.answers));
        case '/api/learn/round':
          return fakeResponse(learnRound(cardsFor(), { mastery: body.mastery }, options.learnSeed ?? body.seed));
        case '/api/learn/answer':
          if (firstAnswerGate && !firstAnswerHeld) {
            firstAnswerHeld = true;
            firstAnswerSignal = init?.signal;
            await firstAnswerGate;
          }
          if (body.override && overrideGate) await overrideGate;
          return fakeResponse(checkLearnAnswer(cardsFor(), { mastery: body.mastery }, body.cardId, body.type, body.response, body.override));
        default:
          return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      }
    })
  );
  return Object.assign(calls, { releaseCards: () => releaseCards(), releaseOverride: () => releaseOverride(), releaseGrade: () => releaseGrade(), releaseBuild: () => releaseBuild(), releaseFirstAnswer: () => releaseFirstAnswer(), firstAnswerSignal: () => firstAnswerSignal });
}

async function openSet() {
  render(<App />);
  fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: NOTES } });
  fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
  await openBlanks();
  await screen.findByLabelText('Blank 1');
}

/** The step of a first Recall round, as the bar marks it. */
const step = () => document.querySelector('.play-steps [aria-current="step"]')?.textContent;

/** A mode's page is titled with the mode's name. */
const modeHeading = (name: string) => screen.getByRole('heading', { level: 2, name });

/** A new set opens on its own page; go on to its blanks. */
async function openBlanks() {
  await goToMode('Fill in blanks');
}

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
  // Screens live in the address (#/notes, #/set/…); start every test at the first screen.
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  gradeFor = () => makeGradeResponse();
});

describe('study set page', () => {
  it("keeps the set's page to what it holds, with the modes, games and progress on the Study page", async () => {
    installStudyFetch();
    await openSet();
    expect(modeHeading('Fill in blanks')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Study modes' })).toBeNull();
    await goToSet();
    expect(screen.getByRole('heading', { level: 2, name: 'Cellular respiration feedback' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: new RegExp(`^Cards ?${CARDS.length}$`) })).toBeTruthy();
    expect(onCards()).toBe(true);
    expect(screen.queryByRole('navigation', { name: 'Study modes' })).toBeNull();
    expect(screen.queryByText(/of \d+ memorized$/)).toBeNull();

    const modes = within(await goStudy()).getAllByRole('button');
    expect(modes.map((m) => m.querySelector('.mode-card-title')?.textContent)).toEqual(['Fill in blanks', 'Flashcards', 'Learn', 'Test', 'Recall']);
    const games = within(screen.getByRole('navigation', { name: 'Games' })).getAllByRole('button');
    expect(games.map((m) => m.querySelector('.mode-card-title')?.textContent)).toEqual(['Match', 'True or false', 'Sort', 'Crossword', 'Assemble', 'Make a custom set']);
    // It is this set's Study page: its name, its exam plan and its cards one tab away.
    expect(screen.getByRole('button', { name: 'Set exam date' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Cards/ }));
    await waitFor(() => expect(onCards()).toBe(true));
  });

  it("Esc on a mode's page goes back to the Study page, but not from a field", async () => {
    installStudyFetch();
    await openSet();
    fireEvent.keyDown(screen.getByLabelText('Blank 1'), { key: 'Escape' });
    expect(modeHeading('Fill in blanks')).toBeTruthy();
    await goToMode('Test');
    await waitFor(() => expect(modeHeading('Test')).toBeTruthy());
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('navigation', { name: 'Study modes' })).toBeTruthy();
  });

  it('flashcards: flip with space, sort with arrows, star, and keep progress per set', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    const first = CARDS[0]!;
    const card = await screen.findByRole('button', { name: 'Flip card' });
    expect(card.textContent).toBe(first.term);
    expect(count()).toBe(`1 of ${CARDS.length}`);

    fireEvent.keyDown(document.body, { key: ' ' });
    expect(screen.getByRole('button', { name: 'Show front' }).textContent).toContain(first.definition);

    fireEvent.keyDown(document.body, { key: 's' });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(count()).toBe(`2 of ${CARDS.length}`);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });

    const progress = loadProgress(currentSetId());
    expect(progress.starred).toEqual([first.id]);
    expect(progress.known).toEqual([first.id]);
    expect(progress.learning).toEqual([CARDS[1]!.id]);

    // Undo puts the last card back.
    fireEvent.keyDown(document.body, { key: 'z' });
    expect(loadProgress(currentSetId()).learning).toEqual([]);

    // The card list, with stars, is on the set's page.
    await goToSet();
    expect(onCards()).toBe(true);
    expect(screen.getByRole('button', { name: `Star ${first.term}` }).getAttribute('aria-pressed')).toBe('true');
  });

  it('flashcards: a held rating shortcut grades only the card the learner chose', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    fireEvent.keyDown(document.body, { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(document.body, { key: 'ArrowRight', repeat: true });
    fireEvent.keyUp(document.body, { key: 'ArrowRight' });
    expect(loadProgress(currentSetId()).known).toEqual([CARDS[0]!.id]);

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(loadProgress(currentSetId()).known).toEqual([CARDS[0]!.id, CARDS[1]!.id]);

    fireEvent.keyDown(document.body, { key: '2' });
    fireEvent.keyDown(document.body, { key: '2', repeat: true });
    expect(loadProgress(currentSetId()).learning).toEqual([CARDS[2]!.id]);
  });

  it('flashcards: a cloze card opens on its sentence whichever side is in front, and the flip is announced (#113)', () => {
    const cloze = CARDS.find((c) => c.kind === 'cloze')!;
    const definition = CARDS.find((c) => c.kind === 'definition')!;
    const props = { starred: [], known: [], learning: [], onSort: () => {}, onToggleStar: () => {}, onRestart: () => {} };
    const announced = () => screen.getByTestId('flash-announce').textContent;

    const { unmount } = render(<Flashcards cards={[cloze, definition]} {...props} />);
    const front = screen.getByRole('button', { name: 'Flip card' });
    expect(front.textContent).not.toContain(plainTerm(cloze.term));
    expect(announced()).toMatch(/^sentence: .*blank/);

    fireEvent.click(front);
    const back = screen.getByRole('button', { name: 'Show front' });
    expect(back.textContent).toContain(plainTerm(cloze.term));
    expect(announced()).toBe(`answer: ${plainTerm(cloze.term)}`);
    unmount();

    // The front-side setting still decides definition cards; a cloze card opens on its sentence either way.
    const { rerender } = render(<Flashcards cards={[definition, cloze]} {...props} />);
    expect(announced()).toMatch(/^term: /);
    setOption('Front', 'Definition');
    expect(announced()).toMatch(/^definition: /);
    rerender(<Flashcards cards={[definition, cloze]} {...props} known={[definition.id]} />);
    expect(screen.getByRole('button', { name: 'Flip card' }).textContent).not.toContain(plainTerm(cloze.term));
    expect(announced()).toMatch(/^sentence: /);
  });

  it('flashcards: focus lands on the pass-done summary when the last card is sorted', async () => {
    const cards = (['Alpha', 'Beta'] as const).map(
      (term) => ({ id: `card_${term.toLowerCase()}`, kind: 'definition', term, definition: `${term} def`, context: '', line: 1 }) as const
    );
    function Wrap() {
      const [known, setKnown] = useState<string[]>([]);
      const [learning, setLearning] = useState<string[]>([]);
      return (
        <Flashcards
          cards={cards}
          starred={[]}
          known={known}
          learning={learning}
          onSort={(id, pile) => {
            setKnown((k) => (pile === 'known' ? [...k.filter((x) => x !== id), id] : k.filter((x) => x !== id)));
            setLearning((l) => (pile === 'learning' ? [...l.filter((x) => x !== id), id] : l.filter((x) => x !== id)));
          }}
          onToggleStar={() => {}}
          onRestart={(k, l) => {
            setKnown(k);
            setLearning(l);
          }}
        />
      );
    }
    render(<Wrap />);
    fireEvent.click(screen.getByRole('button', { name: /Show answer/ }));
    const good = screen.getByRole('button', { name: 'Good' });
    good.focus();
    fireEvent.click(good);
    fireEvent.click(screen.getByRole('button', { name: /Show answer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Good' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: /Pass done/ })));
  });

  it('flashcards: an occlusion card hides its label on the front and reveals the diagram on the back (#286)', async () => {
    const saved = await saveMedia(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'diagram.png', { type: 'image/png' }), 'diagram.png');
    const occ = {
      id: 'card_occflash',
      kind: 'definition',
      term: occlusionMarkdown(saved.id, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }),
      definition: 'Mitochondria',
      context: '',
      line: 1
    } as const;
    render(<Flashcards cards={[occ]} starred={[]} known={[]} learning={[]} onSort={() => {}} onToggleStar={() => {}} onRestart={() => {}} />);

    const flip = await screen.findByRole('button', { name: 'Flip card' });
    await waitFor(() => expect(document.querySelector('.media-occlusion')).toBeTruthy());
    expect(document.querySelector('.media-img')?.getAttribute('alt')).toBe('Hidden label');
    expect(flip.textContent).not.toContain('Mitochondria');

    fireEvent.click(flip);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show front' }).textContent).toContain('Mitochondria'));
    expect(document.querySelector('.media-occlusion')).toBeNull();
    expect(document.querySelector('.media-img')?.getAttribute('src')).toMatch(/^data:image\//);
  });

  it('flashcards: restarting a starred-only pass keeps the piles outside the deck', () => {
    const [starredCard, outsideKnown, outsideLearning] = CARDS as [(typeof CARDS)[0], (typeof CARDS)[0], (typeof CARDS)[0]];
    const onRestart = vi.fn();
    const base = { starred: [starredCard!.id], onSort: () => {}, onToggleStar: () => {}, onRestart };
    const { rerender } = render(<Flashcards cards={CARDS} {...base} known={[outsideKnown!.id]} learning={[outsideLearning!.id]} />);
    setOption('Cards', 'Starred 1');
    fireEvent.click(screen.getByRole('button', { name: /Show answer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Good' }));
    // The parent records the sort; the pass over the one starred card is done.
    rerender(<Flashcards cards={CARDS} {...base} known={[outsideKnown!.id, starredCard!.id]} learning={[outsideLearning!.id]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Restart all' }));
    expect(onRestart).toHaveBeenCalledWith([outsideKnown!.id], [outsideLearning!.id]);
  });

  it('flashcards: the starred-only toggle is disabled when no starred card remains in the set', () => {
    // A starred id whose card was deleted stays in progress for undo, but
    // there is no starred card left to show.
    render(<Flashcards cards={CARDS} starred={['card_deadbeefdeadbeef']} known={[]} learning={[]} onSort={() => {}} onToggleStar={() => {}} onRestart={() => {}} />);
    openSettings();
    expect(screen.getByRole('button', { name: 'Starred 0' }).hasAttribute('disabled')).toBe(true);
  });

  it('test: builds a paper with no answer key, grades it, and records the best score', async () => {
    const calls = installStudyFetch();
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    const paperCall = calls.find((c) => c.url === '/api/test');
    expect(paperCall?.body.sourceMarkdown).toBe(NOTES);

    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hand in anyway' }));
    });
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retake missed' })).toBeTruthy();
    expect(loadProgress(currentSetId()).testBest).toBe(0);
    expect(within(await goStudy()).getByText('best 0%')).toBeTruthy();
  });

  it('learn: answers a choice question through the server and moves mastery', async () => {
    const calls = installStudyFetch();
    await openSet();
    await goToMode('Learn');
    expect(await screen.findByText(/Pick the term/)).toBeTruthy();
    const round = calls.find((c) => c.url === '/api/learn/round');
    expect(round).toBeTruthy();
    const prompt = document.getElementById('learn-prompt')?.textContent ?? '';
    const card = CARDS.find((c) => prompt.includes(c.definition.replace(/\\_\\_\\_\\_/g, '').replace(/\*\*/g, '').trim().slice(0, 12)))!;
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: new RegExp(card.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }));
    });
    expect(await screen.findByText('Right.')).toBeTruthy();
    expect(loadProgress(currentSetId()).mastery[card.id]).toBe(1);
  });

  it('Study lists saved sets, deletes one at once, and Undo brings it back with its progress', async () => {
    installStudyFetch();
    await openSet();
    const list = await goToSets();
    // The card count arrives when the set's cards finish loading; wait for the
    // stored progress instead of racing the fetch.
    await waitFor(() =>
      expect(
        within(list).getByRole('button', { name: /^Cellular respiration feedback/ }).textContent,
      ).toContain(`${CARDS.length} cards`),
    );
    const id = currentSetId();
    expect(loadProgress(id).cardCount).toBe(CARDS.length);
    pickMore('Cellular respiration feedback', 'Delete Cellular respiration feedback');
    expect(screen.getByText('No sets or quizzes here yet')).toBeTruthy();
    expect(screen.getByText('Deleted Cellular respiration feedback.')).toBeTruthy();
    expect(loadProgress(id).cardCount).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(list).getByRole('button', { name: /^Cellular respiration feedback/ })).toBeTruthy();
    expect(loadProgress(id).cardCount).toBe(CARDS.length);

    pickMore('Cellular respiration feedback', 'Delete Cellular respiration feedback');
    expect(screen.getByText('No sets or quizzes here yet')).toBeTruthy();
  });
});

/** Sets and quizzes → Add → Import cards. */
const openImportCards = () => {
  fireEvent.click(within(screen.getByRole('region', { name: 'Sets and quizzes' })).getByRole('button', { name: 'Add' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Import cards' }));
};

describe('match game', () => {
  it('tells screen readers which side each tile shows', () => {
    const cards = CARDS.slice(0, 2);
    render(<Match cards={cards} best={null} onFinish={vi.fn()} random={() => 0.5} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const [a] = cards as [(typeof cards)[0]];
    const side = (text: string) => {
      const tile = screen.getAllByRole('button').find((b) => b.textContent?.startsWith(text.slice(0, 8)))!;
      return document.getElementById(tile.getAttribute('aria-describedby') ?? '')?.textContent?.trim();
    };
    expect(side(a.term)).toBe('Term');
    expect(side(a.definition)).toBe('Definition');
  });

  it('clears right pairs, adds a second for a wrong pair, and reports the time', () => {
    const cards = CARDS.slice(0, 2);
    const onFinish = vi.fn();
    render(<Match cards={cards} best={null} onFinish={onFinish} random={() => 0.5} />);
    setTimer('On');
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    const tile = (text: string) => screen.getAllByRole('button').find((b) => b.textContent === text)!;
    const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

    fireEvent.click(tile(a.term));
    fireEvent.click(tile(b.term));
    expect(screen.getByText(/\+1s/)).toBeTruthy();

    fireEvent.click(tile(a.term));
    fireEvent.click(screen.getAllByRole('button').find((x) => x.textContent?.startsWith(a.definition.slice(0, 8)))!);
    expect(count()).toBe('1 of 2 pairs');
    expect(note()).toBe('1 miss (+1s)');
    fireEvent.click(tile(b.term));
    fireEvent.click(
      screen.getAllByRole('button').find((x) => !x.hasAttribute('disabled') && x !== tile(b.term) && x.matches('.match-tile'))!
    );
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0]![0]).toBeGreaterThanOrEqual(10);
    expect(screen.getByText('New best time.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
  });

  it('without the timer it counts pairs, and keeps no time or best', () => {
    const cards = CARDS.slice(0, 2).map((card, n) => ({ ...card, term: `Term ${n}`, definition: `Meaning ${n}` }));
    const onFinish = vi.fn();
    render(<Match cards={cards} best={40} onFinish={onFinish} random={() => 0.5} />);
    expect(screen.queryByText(/Best/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    for (const card of cards)
      for (const text of [card.term, card.definition])
        fireEvent.click(screen.getAllByRole('button').find((b) => b.textContent === text)!);
    expect(screen.getByRole('heading', { name: 'All pairs matched.' })).toBeTruthy();
    expect(screen.queryByText(/Best|New best/)).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('deals no two tiles with the same definition text', () => {
    const dupCards = [
      { id: 'card_0000000000000001', term: 'Alpha', definition: 'Same answer', line: 1, side: 'term' },
      { id: 'card_0000000000000002', term: 'Beta', definition: 'Same answer', line: 2, side: 'term' },
      { id: 'card_0000000000000003', term: 'Gamma', definition: 'Gamma def', line: 3, side: 'term' },
      { id: 'card_0000000000000004', term: 'Delta', definition: 'Delta def', line: 4, side: 'term' }
    ];
    render(<Match cards={dupCards as never} best={null} onFinish={() => {}} random={() => 0.5} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    expect(screen.getAllByRole('button', { name: 'Same answer' })).toHaveLength(1);
  });

  it('needs two different pairs, not just two cards', () => {
    const sameCards = [1, 2, 3].map((n) => ({
      id: `card_000000000000000${n}`,
      term: `Term ${n}`,
      definition: 'Same answer',
      line: n,
      side: 'term'
    }));
    render(<Match cards={sameCards as never} best={null} onFinish={() => {}} random={() => 0.5} />);
    expect(screen.getByText(/different terms and definitions/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull();
  });
});

describe('card editing and import (PRD-10)', () => {
  it('edits, adds, deletes with undo, and sends the edits with every study request', async () => {
    const calls = installStudyFetch();
    await openSet();
    await goToSet();
    const first = CARDS[0]!;
    const term = plainTerm(first.term);
    fireEvent.click(await screen.findByRole('button', { name: `Edit ${term}` }));
    fireEvent.change(screen.getByLabelText('Definition'), { target: { value: 'My own definition' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('My own definition')).toBeTruthy();
    expect(loadProgress(currentSetId()).edits.changed?.[first.id]).toEqual({ term: first.term, definition: 'My own definition' });
    expect(calls.filter((c) => c.url === '/api/cards').at(-1)?.body.edits.changed[first.id].definition).toBe('My own definition');

    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    fireEvent.change(screen.getByLabelText('Term'), { target: { value: 'Lactate' } });
    fireEvent.change(screen.getByLabelText('Definition'), { target: { value: 'Made when oxygen runs out' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Made when oxygen runs out')).toBeTruthy();
    expect(screen.getByRole('button', { name: new RegExp(`^Cards ?${CARDS.length + 1}$`) })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Lactate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete card' }));
    await waitFor(() => expect(screen.queryByText('Made when oxygen runs out')).toBeNull());
    expect(screen.getByText('Deleted “Lactate”.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Made when oxygen runs out')).toBeTruthy();

    // Learn sends the same edits, so the server checks the learner's version.
    await goToMode('Learn');
    await screen.findByText(/Pick the term|Type the term/);
    expect(calls.filter((c) => c.url === '/api/learn/round').at(-1)?.body.edits.added).toEqual([{ term: 'Lactate', definition: 'Made when oxygen runs out' }]);
  });

  it('imports pasted cards into a set with a preview first', async () => {
    installStudyFetch();
    await openSet();
    await goToSet();
    await pickSetMore('Import cards');
    fireEvent.change(screen.getByLabelText('Cards to import'), { target: { value: 'Lactate\tMade without oxygen\nEthanol\tMade by yeast\nno tab here' } });
    expect(screen.getByText(/2 cards · room for \d+ more · 1 line will be skipped/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' }));
    expect(await screen.findByText('Made by yeast')).toBeTruthy();
    expect(loadProgress(currentSetId()).edits.added).toHaveLength(2);
  });

  it('keeps an imported 1000-character card containing a supplementary Unicode letter', async () => {
    installStudyFetch();
    await openSet();
    await goToSet();
    await pickSetMore('Import cards');
    const definition = 'a'.repeat(999) + '𠮷';
    fireEvent.change(screen.getByLabelText('Cards to import'), { target: { value: 'Long definition\t' + definition } });
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));
    expect(loadProgress(currentSetId()).edits.added).toEqual([{ term: 'Long definition', definition }]);
  });

  it('creates a new set from imported cards', async () => {
    const calls = installStudyFetch();
    render(<App />);
    await goToSets();
    openImportCards();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Fermentation' } });
    fireEvent.change(screen.getByLabelText('Cards to import'), { target: { value: 'Lactate\tMade without oxygen\nEthanol\tMade by yeast' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create set with 2 cards' }));
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'Fermentation' })).toBeTruthy();
    const generated = calls.find((c) => c.url === '/api/generate');
    expect(generated?.body.sourceMarkdown).toBe('# Fermentation\n\n- **Lactate**: Made without oxygen\n- **Ethanol**: Made by yeast\n');
  });
});

describe('spaced review and progress (PRD-3, PRD-4)', () => {
  it('records flashcard sorting as review state and shows progress', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    const review = loadProgress(currentSetId()).review[CARDS[0]!.id];
    expect(review).toMatchObject({ box: 1, misses: 1, seen: 1 });
    await goStudy();
    expect(await screen.findByText(`0 of ${CARDS.length} memorized`)).toBeTruthy();
  });

  it('uses the four flashcard ratings as different FSRS reviews', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    fireEvent.keyDown(document.body, { key: '1' });
    fireEvent.keyDown(document.body, { key: '4' });
    const review = loadProgress(currentSetId()).review;
    const again = review[CARDS[0]!.id]!.fsrs!;
    const easy = review[CARDS[1]!.id]!.fsrs!;
    expect(easy.due - again.due).toBe(7);
    expect(review[CARDS[0]!.id]).toMatchObject({ misses: 1 });
    expect(review[CARDS[1]!.id]).toMatchObject({ misses: 0 });
  });

  const inputDate = (daysAhead: number): string => {
    const date = new Date();
    date.setDate(date.getDate() + daysAhead);
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  };

  it('saves an exam date and changes the visible daily target predictably', async () => {
    installStudyFetch();
    await openSet();
    await goStudy();
    // Put away until asked for, and a set not studied yet shows no scores or zeros.
    expect(screen.queryByLabelText('Exam date')).toBeNull();
    expect(screen.queryByText(/of \d+ memorized$/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Set exam date' }));
    const link = screen.getByRole('button', { name: 'Set exam date' });
    const pick = (daysAhead: number) => fireEvent.click(screen.getByRole('group', { name: 'Exam date' }).querySelector(`[data-day="${inputDate(daysAhead)}"]`)!);
    pick(1);
    // Picking a day puts the calendar away; the link then says the day and how long is left, and has the focus.
    expect(screen.queryByLabelText('Exam date')).toBeNull();
    expect(link.textContent).toMatch(/^Exam .* · 1 day left$/);
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    expect(await screen.findByText('20 a day is enough.')).toBeTruthy();
    expect(screen.getByText('day left')).toBeTruthy();

    pick(2);
    expect(link.textContent).toMatch(/ · 2 days left$/);
    fireEvent.click(link);
    expect(screen.getByText('days left')).toBeTruthy();
    expect(loadRecent().find((row) => row.id === currentSetId())).toMatchObject({ examDate: inputDate(2) });

    fireEvent.click(screen.getByRole('button', { name: 'Reviews a day: other number' }));
    fireEvent.change(screen.getByLabelText('Reviews a day, 1 to 500'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));
    expect(await screen.findByText(/^1 a day is not enough\. The busiest day needs \d+\.$/)).toBeTruthy();
    expect(loadRecent().find((row) => row.id === currentSetId())).toMatchObject({ examCapacity: 1 });
    // Put away again, the link says what was set, and a plan that cannot be met still says so.
    expect(link.textContent).toMatch(/^Exam .* · 2 days left · 1 review a day$/);
    fireEvent.click(link);
    expect(screen.queryByLabelText('Exam date')).toBeNull();
    expect(screen.getByText(/^1 a day is not enough/)).toBeTruthy();
    fireEvent.click(link);

    // Removing the exam drops the set's own date and pace, so the defaults (or the folder's) apply again.
    fireEvent.click(screen.getByRole('button', { name: 'Remove exam' }));
    expect(screen.queryByLabelText('Exam date')).toBeNull();
    expect(link.textContent).toBe('Set exam date');
    const row = loadRecent().find((saved) => saved.id === currentSetId());
    expect(row?.examDate).toBeUndefined();
    expect(row?.examCapacity).toBeUndefined();
  });

  it('does not offer Remove exam for a set whose own exam date has passed', async () => {
    installStudyFetch();
    const id = saveNotesSet();
    saveRecent(loadRecent().map((row) => (row.id === id ? { ...row, examDate: '2020-01-01' } : row)));
    await openSet();
    await goStudy();
    fireEvent.click(await screen.findByRole('button', { name: 'Set exam date' }));
    expect(screen.queryByRole('button', { name: 'Remove exam' })).toBeNull();
  });

  it('lets a set remove a pace it set without an exam date', async () => {
    installStudyFetch();
    await openSet();
    await goStudy();
    fireEvent.click(await screen.findByRole('button', { name: 'Set exam date' }));
    fireEvent.click(screen.getByRole('radio', { name: '50' }));
    expect(loadRecent().find((row) => row.id === currentSetId())).toMatchObject({ examCapacity: 50 });
    fireEvent.click(screen.getByRole('button', { name: 'Remove exam' }));
    const row = loadRecent().find((saved) => saved.id === currentSetId());
    expect(row?.examCapacity).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Set exam date' })).toBeTruthy();
  });

  it('undoing a flashcard sort restores the review schedule it replaced (#217)', async () => {
    installStudyFetch();
    const prior: { box: 2; due: number; seen: number; misses: number } = { box: 2, due: 12345, seen: 3, misses: 1 };
    updateStoredProgress(saveNotesSet(), (p) => ({ ...p, review: { [CARDS[0]!.id]: prior } }));
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(loadProgress(currentSetId()).review[CARDS[0]!.id]).toMatchObject({ box: 1, misses: 2, seen: 4 });
    fireEvent.keyDown(document.body, { key: 'z' });
    expect(loadProgress(currentSetId()).review[CARDS[0]!.id]).toEqual({
      ...prior,
      fsrs: expect.objectContaining({ due: 12345, stability: 1.2931, reviews: 3, lapses: 1 })
    });
    expect(screen.getByRole('button', { name: 'Flip card' })).toBeTruthy();
  });

  it('undoing a sort with no prior schedule removes the entry the sort wrote (#217)', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(loadProgress(currentSetId()).review[CARDS[0]!.id]).toMatchObject({ box: 1, misses: 1, seen: 1 });
    fireEvent.keyDown(document.body, { key: 'z' });
    expect(loadProgress(currentSetId()).review[CARDS[0]!.id]).toBeUndefined();
  });

  it('an "I was right" override replaces the review schedule from before the answer (#217)', async () => {
    installStudyFetch();
    // Mastery 1 makes Learn ask typed (written) questions, the only kind with an override.
    // Every card starts from the same prior schedule, whichever one is asked first.
    const prior: { box: 2; due: number; seen: number; misses: number } = { box: 2, due: 999, seen: 3, misses: 1 };
    updateStoredProgress(saveNotesSet(), (p) => ({
      ...p,
      mastery: Object.fromEntries(CARDS.map((c) => [c.id, 1])),
      review: Object.fromEntries(CARDS.map((c) => [c.id, prior]))
    }));
    await openSet();
    await goToMode('Learn');
    expect(await screen.findByText(/Type the term/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Type the term'), { target: { value: 'definitely wrong' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    });
    const expectedText = (await screen.findByText(/was the answer/)).textContent ?? '';
    const card = CARDS.find((c) => expectedText.includes(plainTerm(c.term)))!;
    fireEvent.click(await screen.findByRole('button', { name: 'I was right' }));
    expect(await screen.findByText('Marked right.')).toBeTruthy();
    // scheduleReview(prior, 'correct'): one step up from the prior schedule, counted once.
    expect(loadProgress(currentSetId()).review[card.id]).toMatchObject({ box: 3, seen: 4, misses: 1 });
  });

  it('waits for a pending Learn override before advancing to the next card', async () => {
    const calls = installStudyFetch({ holdLearnOverride: true });
    updateStoredProgress(saveNotesSet(), (p) => ({
      ...p,
      mastery: Object.fromEntries(CARDS.map((c) => [c.id, 1]))
    }));
    await openSet();
    await goToMode('Learn');
    await screen.findByText(/Type the term/);
    const prompt = document.querySelector('.learn-prompt')!.textContent;
    fireEvent.change(screen.getByPlaceholderText('Type the term'), { target: { value: 'definitely wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'I was right' }));
    expect(calls.filter(({ url, body }) => url === '/api/learn/answer' && body.override)).toHaveLength(1);
    const continueButton = screen.getByRole('button', { name: /Continue/ }) as HTMLButtonElement;
    fireEvent.click(continueButton);
    expect(document.querySelector('.learn-prompt')!.textContent).toBe(prompt);
    expect(continueButton.disabled).toBe(true);
    await act(async () => calls.releaseOverride());
    expect(await screen.findByText('Marked right.')).toBeTruthy();
    expect(continueButton.disabled).toBe(false);
    fireEvent.click(continueButton);
    expect(document.querySelector('.learn-prompt')!.textContent).not.toBe(prompt);
    expect(screen.queryByText('Marked right.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Answer' })).toBeTruthy();
  });

  it('does not overwrite a reopened Learn visit with a delayed answer from the previous visit', async () => {
    const calls = installStudyFetch({ holdFirstLearnAnswer: true, learnSeed: '1' });
    updateStoredProgress(saveNotesSet(), (p) => ({
      ...p,
      mastery: Object.fromEntries(CARDS.map((c) => [c.id, 1]))
    }));
    await openSet();
    await goToMode('Learn');
    await screen.findByText(/Type the term/);
    fireEvent.change(screen.getByPlaceholderText('Type the term'), { target: { value: 'definitely wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(calls.filter(({ url }) => url === '/api/learn/answer')).toHaveLength(1);
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    await goToMode('Learn');
    await screen.findByText(/Type the term/);
    // Seed 1 opens on the cloze whose prompt also contains Exergonic's
    // definition. Match the actual issued card, not the first substring
    // found inside a different question's text.
    expect(document.querySelector('.learn-prompt')!.textContent).toContain('Rule of thumb: if energy is released');
    const card = CARDS.find((c) => c.term === 'exergonic and catabolic')!;
    fireEvent.change(screen.getByPlaceholderText('Type the term'), { target: { value: plainTerm(card.term) } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await screen.findByText('Right.');
    const before = loadProgress(currentSetId());
    expect(before.mastery[card.id]).toBe(2);
    await act(async () => calls.releaseFirstAnswer());
    expect(loadProgress(currentSetId()).mastery).toEqual(before.mastery);
    expect(loadProgress(currentSetId()).review).toEqual(before.review);
    expect(calls.firstAnswerSignal()?.aborted).toBe(true);
  });

  it('keeps progress the browser refused to store, says so, and saves it on Retry (#193)', async () => {
    installStudyFetch();
    await openSet();
    const key = `blanklearn:set:v1:${currentSetId()}`;
    const realSetItem = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, value: string) {
      if (k === key) throw new DOMException('full', 'QuotaExceededError');
      realSetItem.call(this, k, value);
    });
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    const banner = (await screen.findByText(/browser storage is full\./)).closest('[role="alert"]') as HTMLElement;
    expect(banner.textContent).toContain('Not saved: browser storage is full.');
    // This visit still has the progress; storage doesn't.
    expect(loadProgress(currentSetId()).review[CARDS[0]!.id]).toMatchObject({ misses: 1 });
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').review?.[CARDS[0]!.id]).toBeUndefined();

    setItem.mockRestore();
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Not saved/)).toBeNull());
    expect(JSON.parse(localStorage.getItem(key)!).review[CARDS[0]!.id]).toMatchObject({ misses: 1 });
  });

  it('records graded notes as an attempt and feeds missed card terms into review', async () => {
    installStudyFetch();
    const term = plainTerm(CARDS[0]!.term);
    gradeFor = () =>
      makeGradeResponse({
        results: makeGradeResponse().results.map((r, i) => (i === 1 ? { ...r, expected: term, normalizedExpected: term.toLowerCase() } : r))
      });
    await openSet();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]!);
    });
    await screen.findByRole('heading', { name: '1 of 2 correct' });
    const progress = loadProgress(currentSetId());
    expect(progress.attempts).toEqual([expect.objectContaining({ mode: 'notes', correct: 1, total: 2, missed: [CARDS[0]!.id] })]);
    expect(progress.review[CARDS[0]!.id]).toMatchObject({ box: 1, misses: 1 });
  });

  it('records a quick notes grade only after the cards can map its missed answers', async () => {
    const calls = installStudyFetch({ holdCards: true });
    const term = plainTerm(CARDS[0]!.term);
    gradeFor = () =>
      makeGradeResponse({
        results: makeGradeResponse().results.map((r, i) => (i === 1 ? { ...r, expected: term, normalizedExpected: term.toLowerCase() } : r))
      });
    await openSet();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Check answers' })[0]!);
    });
    // The grade arrived while /api/cards is still in flight: the result shows, but
    // an attempt recorded now would lose the card that the missed answer belongs to.
    expect(await screen.findByRole('heading', { name: '1 of 2 correct' })).toBeTruthy();
    expect(loadProgress(currentSetId()).attempts).toEqual([]);
    await act(async () => {
      calls.releaseCards();
    });
    await waitFor(() => expect(loadProgress(currentSetId()).attempts).toHaveLength(1));
    const progress = loadProgress(currentSetId());
    expect(progress.attempts).toEqual([expect.objectContaining({ mode: 'notes', correct: 1, total: 2, missed: [CARDS[0]!.id] })]);
    expect(progress.review[CARDS[0]!.id]).toMatchObject({ box: 1, misses: 1 });
  });

  it('reviews due cards across sets with written answers checked on the server', async () => {
    const calls = installStudyFetch();
    await openSet();
    const card = CARDS[1]!;
    updateStoredProgress(currentSetId(), (p) => ({ ...p, review: { [card.id]: { box: 2, due: 0, seen: 2, misses: 0 } } }));
    // Review lives on Study: its due card leads there.
    fireEvent.click(screen.getByRole('button', { name: 'Back to Study' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review 1 due' }));
    expect(await screen.findByText(/1 \/ 1 · Type the term/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/./, { selector: 'input.play-input' }), { target: { value: plainTerm(card.term) } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    });
    expect(await screen.findByText('Right.')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/learn/answer')?.body).toMatchObject({ cardId: card.id, type: 'written' });
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('1/1')).toBeTruthy();
    const progress = loadProgress(currentSetId());
    expect(progress.review[card.id]).toMatchObject({ box: 3, seen: 3 });
    expect(progress.attempts.at(-1)).toMatchObject({ mode: 'review', correct: 1, total: 1 });
    // Done returns to where the learner came from: Study.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(window.location.hash).toBe('#/study'));
  });

  it('says when nothing is due', async () => {
    installStudyFetch();
    render(<App />);
    act(() => {
      window.location.hash = '#/review';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText('Nothing to review yet.')).toBeTruthy();
    // With nothing studied yet, the way on is to start studying.
    expect(screen.getByRole('button', { name: 'Start studying' })).toBeTruthy();
  });
});

describe('notes with no safe blanks (#203)', () => {
  it('saves the set with no blanks and keeps flashcards available', async () => {
    installStudyFetch({ emptyGenerate: true });
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), {
      // A line of prose too: notes that are only a card list offer the card modes only.
      target: { value: '# Names\n\n- **United States**: USA\n\nShort names are fine.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByText('No blanks at this difficulty')).toBeTruthy();
    const saved = JSON.parse(localStorage.getItem('blanklearn:recent:v1')!);
    expect(saved[0].blankCount).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: /^Back to / }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Study modes' })).getByText('Flashcards'));
    expect((await screen.findAllByText(/United States/)).length).toBeGreaterThan(0);
  });
});

describe('mode work kept between visits', () => {
  it('restores an unfinished practice test when the mode is reopened (#208)', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    const paper = within(screen.getByRole('region', { name: 'Practice test' }));
    const radio = paper.getAllByRole('radio')[0]!;
    fireEvent.click(radio);
    expect(loadProgress(currentSetId()).testDraft?.paper.testId).toBeTruthy();
    expect(Object.values(loadProgress(currentSetId()).testDraft?.answers ?? {})).toContain(0);

    await goToMode('Flashcards');
    await goToMode('Test');
    // The same paper comes back (no setup screen) with the answer still stored.
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull();
    expect(Object.values(loadProgress(currentSetId()).testDraft?.answers ?? {})).toContain(0);
  });

  it('cancels a pending retake on New test without releasing a newer build', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in anyway' }));
    expect(await screen.findByLabelText('Test result')).toBeTruthy();

    const orig = globalThis.fetch;
    let releaseRetake = () => {};
    let releaseNew = () => {};
    const retakeGate = new Promise<void>((resolve) => { releaseRetake = resolve; });
    const newGate = new Promise<void>((resolve) => { releaseNew = resolve; });
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]) === '/api/test') {
        signals.push(args[1]?.signal);
        await (signals.length === 1 ? retakeGate : newGate);
      }
      return orig(...args);
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Retake missed' }));
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'New test' }));
    expect(signals[0]?.aborted).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    await waitFor(() => expect(signals).toHaveLength(2));
    await act(async () => { releaseRetake(); });
    expect(loadProgress(currentSetId()).testDraft ?? null).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Building…' }).disabled).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await act(async () => { releaseNew(); });
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    expect(loadProgress(currentSetId()).testDraft?.request.cardIds).toBeUndefined();
    expect(loadProgress(currentSetId()).testDraft?.paper.testId).toBeTruthy();
  });

  it('does not persist a test generated after leaving the mode', async () => {
    const calls = installStudyFetch({ holdTestBuild: true });
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/test')).toBe(true));
    await goToMode('Flashcards');
    await act(async () => { calls.releaseBuild(); });
    expect(loadProgress(currentSetId()).testDraft ?? null).toBeNull();
    await goToMode('Test');
    expect(await screen.findByRole('button', { name: 'Ready' })).toBeTruthy();
  });

  it('does not clear the reopened test draft or record an abandoned grade when a late response arrives', async () => {
    const calls = installStudyFetch({ holdTestGrade: true });
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in anyway' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/test/grade')).toBe(true));
    await goToMode('Flashcards');
    await goToMode('Test');
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    const paper = within(screen.getByRole('region', { name: 'Practice test' }));
    fireEvent.click(paper.getAllByRole('radio')[0]!);
    const setId = currentSetId();
    const draft = loadProgress(setId).testDraft;
    expect(Object.values(draft?.answers ?? {})).toContain(0);
    await act(async () => { calls.releaseGrade(); });
    expect(loadProgress(setId).testDraft).toEqual(draft);
    expect(loadProgress(setId).attempts.filter((a) => a.mode === 'test')).toEqual([]);
  });

  it('clears the saved test draft once the test is graded', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Test');
    fireEvent.click(await screen.findByRole('button', { name: 'Ready' }));
    expect(await screen.findByRole('button', { name: 'Hand in' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hand in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hand in anyway' }));
    expect(await screen.findByLabelText('Test result')).toBeTruthy();
    expect(loadProgress(currentSetId()).testDraft ?? null).toBeNull();
  });

  it('reopens a checked recall draft at picking, without its text (#218)', () => {
    render(
      <Recall
        title="Notes"
        notes={NOTES}
        cards={CARDS}
        best={null}
        onChecked={() => {}}
        onStudyMissed={() => {}}
        draft={{ sectionTitle: null, text: 'already checked', phase: 'checked' }}
      />
    );
    expect(screen.queryByLabelText('Everything you remember')).toBeNull();
    expect(screen.getAllByRole('button', { name: /terms$/ }).length).toBeGreaterThan(0);
  });

  it('resumes a later recall round without recording it as a first try', () => {
    const onChecked = vi.fn();
    const mitochondria = CARDS.find((c) => c.term.includes('Mitochondria')) ?? CARDS[0]!;
    render(
      <Recall
        title="Notes"
        notes={NOTES}
        cards={CARDS}
        best={null}
        onChecked={onChecked}
        onStudyMissed={() => {}}
        draft={{ sectionTitle: null, text: 'the powerhouse', phase: 'write', checks: 1, recalled: [mitochondria.id] }}
      />
    );
    expect(count()).toBe(`1 of ${CARDS.length} recalled`);
    fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    expect(onChecked).not.toHaveBeenCalled();
  });

  it('falls back to picking when the saved recall section is gone (#218)', () => {
    render(
      <Recall
        title="Notes"
        notes={NOTES}
        cards={CARDS}
        best={null}
        onChecked={() => {}}
        onStudyMissed={() => {}}
        draft={{ sectionTitle: 'No such section', text: 'half', phase: 'write' }}
      />
    );
    expect(screen.queryByLabelText('Everything you remember')).toBeNull();
    expect(screen.getAllByRole('button', { name: /terms$/ }).length).toBeGreaterThan(0);
  });

  it('restores the recall sitting where it was left (#218)', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Recall');
    fireEvent.click((await screen.findAllByRole('button', { name: /terms$/ }))[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Skip to memory' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'half written' } });
    expect(loadProgress(currentSetId()).recallDraft).toMatchObject({ text: 'half written', phase: 'write' });

    await goToMode('Flashcards');
    await goToMode('Recall');
    expect(((await screen.findByLabelText('Everything you remember')) as HTMLTextAreaElement).value).toBe('half written');
    expect(step()).toBe('3 From memory');
  });

  it('keeps the shuffled flashcards order when the mode is reopened (#222)', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    setOption('Order', 'Shuffled');
    const announced = () => screen.getByTestId('flash-announce').textContent;
    const first = announced();
    expect(loadProgress(currentSetId()).flashcardOrder).toBeTruthy();

    await goToMode('Learn');
    await goToMode('Flashcards');
    await screen.findByRole('button', { name: 'Flip card' });
    expect(announced()).toBe(first);

    openSettings();
    expect(screen.getByRole('button', { name: 'Shuffled' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'In order' }));
    expect(loadProgress(currentSetId()).flashcardOrder ?? null).toBeNull();
  });
});

describe('saved card edits that no longer apply', () => {
  it('tells the learner instead of dropping the edit silently', async () => {
    installStudyFetch();
    // A saved added card that duplicates an extracted card can never be applied.
    updateStoredProgress(saveNotesSet(), (p) => ({
      ...p,
      edits: { added: [{ term: CARDS[0]!.term, definition: CARDS[0]!.definition }] }
    }));
    await openSet();
    const warning = /saved card edits couldn't be applied/;
    expect(await screen.findByText(warning)).toBeTruthy();

    // It is about this set, so it does not follow the learner to other pages.
    fireEvent.click(screen.getByRole('button', { name: 'Back to Study' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Notes' }));
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
  });
});

describe('a set past the 200-card cap', () => {
  const bigCards = Array.from({ length: 200 }, (_v, i) => ({
    id: `card_big${i}`,
    kind: 'definition' as const,
    term: `Topic ${i}`,
    definition: `Explanation ${i}`,
    context: '',
    line: i + 1
  }));
  const bigStudy = (totalCards?: number): StudySetState => ({
    setId: 'big-set',
    source: { sourceMarkdown: '# Big' },
    cards: bigCards,
    cardsError: null,
    progress: loadProgress('big-set'),
    updateProgress: () => {},
    waitForCards: async () => bigCards,
    reload: () => {},
    ...(totalCards === undefined ? {} : { totalCards })
  });
  const NOTICE = 'Showing the first 200 of 500 cards. Split the notes into smaller sets to study the rest.';

  it('says so over the set\'s cards instead of quietly stopping at 200', () => {
    render(<SetCardList title="Big" difficulty={45} study={bigStudy(500)} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('says so in Flashcards', () => {
    render(<StudyMode mode="flashcards" title="Big" difficulty={45} study={bigStudy(500)} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('shows no notice when the notes fit the cap', () => {
    render(<SetCardList title="Big" difficulty={45} study={bigStudy()} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe('edit blanks (UX-1)', () => {
  it('removes a blank, keeps typed answers by range, persists the override, and undoes', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.change(screen.getByLabelText('Blank 2'), { target: { value: 'kept answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit blanks' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove blank 1' }));
    });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2));
    const regenerated = calls.filter((c) => c.url === '/api/generate')[1]!;
    expect(regenerated.body.overrides).toEqual({ exclude: [{ range: { start: 10, end: 15 } }] });
    // The request being sent is not the save: wait for the recent-set write
    // itself, as in #123.
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('blanklearn:recent:v1')!)[0].overrides).toEqual({
        exclude: [{ range: { start: 10, end: 15 } }],
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(3));
    expect(calls.filter((c) => c.url === '/api/generate')[2]!.body.overrides).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect((screen.getByLabelText('Blank 2') as HTMLInputElement).value).toBe('kept answer');
  });

  it('keeps the last-blank removal when no blanks remain, and undo brings it back (#221)', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.click(screen.getByRole('button', { name: 'Edit blanks' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove blank 1' }));
    });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove blank 1' }));
    });
    expect(await screen.findByText('No blanks at this difficulty')).toBeTruthy();
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('blanklearn:recent:v1')!);
      expect(saved[0].overrides?.exclude).toHaveLength(2);
      expect(saved[0].blankCount).toBe(0);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(4));
    expect(calls.filter((c) => c.url === '/api/generate')[3]!.body.overrides?.exclude).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
  });

  it('blanks a typed phrase by its place in the notes, and explains a miss', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.click(screen.getByRole('button', { name: 'Edit blanks' }));
    fireEvent.change(screen.getByLabelText('Word or phrase to blank'), { target: { value: 'not in these notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Blank it' }));
    expect(screen.getByRole('alert').textContent).toContain("Couldn't find");
    const word = 'glucose';
    const start = NOTES.search(/(?<![\p{L}\p{N}])glucose(?![\p{L}\p{N}])/u);
    fireEvent.change(screen.getByLabelText('Word or phrase to blank'), { target: { value: word } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Blank it' }));
    });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(2));
    expect(calls.filter((c) => c.url === '/api/generate')[1]!.body.overrides).toEqual({ include: [{ range: { start, end: start + word.length } }] });
  });
});


describe('navigation: addresses, Back, breadcrumb, library', () => {
  const goBackTo = (hash: string) =>
    act(() => {
      // What the browser does on Back: the address changes, then popstate fires.
      history.replaceState(null, '', hash);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  const setHash = () => `#/set/${currentSetId()}`;

  it('gives each mode an address, and Back returns to the previous mode', async () => {
    installStudyFetch();
    await openSet();
    await waitFor(() => expect(location.hash).toBe(`${setHash()}/blanks`));
    await goToSet();
    await waitFor(() => expect(location.hash).toBe(setHash()));
    await goToMode('Flashcards');
    await waitFor(() => expect(location.hash).toBe(`${setHash()}/flashcards`));
    await goToMode('Learn');
    await waitFor(() => expect(location.hash).toBe(`${setHash()}/learn`));

    goBackTo(`${setHash()}/flashcards`);
    expect(modeHeading('Flashcards')).toBeTruthy();
    goBackTo(setHash());
    expect(onCards()).toBe(true);
    goBackTo(`${setHash()}/blanks`);
    expect(modeHeading('Fill in blanks')).toBeTruthy();
  });

  it('keeps the open set (and its answers) when visiting Home and Study', async () => {
    const calls = installStudyFetch();
    await openSet();
    fireEvent.change(screen.getByLabelText('Blank 1'), { target: { value: 'typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Study' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Home' }));
    expect((screen.getByLabelText('Your notes') as HTMLTextAreaElement).value).toBe('');

    const row = within(await goToSets()).getByRole('button', { name: /^Cellular respiration feedback/ });
    fireEvent.click(row);
    await goToMode('Fill in blanks');
    expect((screen.getByLabelText('Blank 1') as HTMLInputElement).value).toBe('typed');
    expect(calls.filter((c) => c.url === '/api/generate')).toHaveLength(1);
  });

  it('a mode and its set\'s cards have no breadcrumb; both are part of Study', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Test');
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    await goToSet();
    const main = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(main.getByRole('button', { name: /^Study/ }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Study' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Modes' }));
    await waitFor(() => expect(location.hash).toBe('#/study'));
  });

  it('opens a saved set named in the address, in the named mode', async () => {
    const calls = installStudyFetch();
    await openSet();
    // A later visit straight to the set's flashcards: nothing restored, the set is found by id.
    cleanup();
    clearSavedSession();
    history.replaceState(null, '', `${setHash()}/flashcards`);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Flip card' })).toBeTruthy();
    expect(modeHeading('Flashcards')).toBeTruthy();
    const generates = calls.filter((c) => c.url === '/api/generate');
    expect(generates).toHaveLength(2);
    expect(generates[1]!.body.sourceMarkdown).toBe(NOTES);
    expect(location.hash).toBe(`${setHash()}/flashcards`);
  });

  it('sends an unknown set address to the list of sets, saying why', async () => {
    installStudyFetch();
    history.replaceState(null, '', '#/set/deadbeef/learn');
    render(<App />);
    expect(await screen.findByText("That set isn't saved in this browser.")).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Sets and quizzes' })).toBeTruthy();
    await waitFor(() => expect(location.hash).toBe('#/sets'));
  });

  it('recall loops: pick a part, read, write, re-read only what was left out, rewrite until done', async () => {
    const calls = installStudyFetch();
    await openSet();
    await goToMode('Recall');
    // The sample's four numbered sections, plus the whole note.
    const parts = await screen.findAllByRole('button', { name: /terms$/ });
    expect(parts.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringMatching(/^All of .*12 terms$/),
      expect.stringMatching(/^1\. Exergonic.*4 terms$/),
      expect.stringMatching(/^2\..*2 terms$/),
      expect.stringMatching(/^3\. ATP yield by stage4 terms$/),
      expect.stringMatching(/^4\. What oxygen becomes2 terms$/)
    ]);
    fireEvent.click(parts[1]!);
    // Read: the part's own notes.
    expect(screen.getByLabelText(/^Notes: 1\. Exergonic/).textContent).toContain('Exergonic');
    expect(step()).toBe('1 Read');
    const sent = calls.length;
    // Type over the notes: the part as plain text, each key marked right or wrong.
    fireEvent.click(screen.getByRole('button', { name: 'Type it out' }));
    expect(step()).toBe('2 Type it out');
    const typing = document.querySelector('.to-text')!;
    expect(typing.textContent).toContain('Exergonic means energy is released.');
    expect(typing.textContent).not.toContain('**');
    const box = screen.getByLabelText('Type the notes out');
    fireEvent.change(box, { target: { value: '1. Exergx' } });
    expect(document.querySelectorAll('.to-bad')).toHaveLength(1);
    expect(document.querySelector('.to-bad')?.textContent).toBe('o');
    expect(screen.getByText(/typed · 89% right$/)).toBeTruthy();
    // Pasting doesn't count as typing.
    expect(fireEvent.paste(box)).toBe(false);
    // Then hide it: the memory box starts empty and the notes are gone.
    fireEvent.click(screen.getByRole('button', { name: 'Hide it and write from memory' }));
    expect(screen.queryByLabelText(/^Notes:/)).toBeNull();
    expect(step()).toBe('3 From memory');
    expect((screen.getByLabelText('Everything you remember') as HTMLTextAreaElement).value).toBe('');
    // The copy is practice only: nothing is saved or sent.
    expect(loadProgress(currentSetId()).attempts).toHaveLength(0);
    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'Exergonic reactions release energy; anabolic ones build.' } });
    check();
    const score = () => document.querySelector('.recall .play-title')?.textContent;
    expect(score()).toBe('2 / 4');
    // Checked in the browser: nothing new goes to the server.
    expect(calls.length).toBe(sent);
    const section = CARDS.filter((c) => ['Exergonic', 'Catabolic', 'Endergonic', 'Anabolic'].includes(c.term));
    const missed = section.filter((c) => ['Catabolic', 'Endergonic'].includes(c.term)).map((c) => c.id);
    expect(loadProgress(currentSetId()).attempts).toEqual([expect.objectContaining({ mode: 'recall', correct: 2, total: 4, missed })]);

    // Re-read only what was left out, then rewrite.
    fireEvent.click(screen.getByRole('button', { name: "Show what's left" }));
    expect(screen.getByRole('heading', { name: 'Re-read the 2 you left out' })).toBeTruthy();
    const left = document.querySelectorAll('.recall-left li');
    expect([...left].map((li) => li.querySelector('strong')?.textContent)).toEqual(['Catabolic', 'Endergonic']);
    // Type out only the missing sentences, then rewrite from memory.
    fireEvent.click(screen.getByRole('button', { name: 'Type them out first' }));
    expect(screen.getByRole('heading', { name: 'Type out the 2 you left out' })).toBeTruthy();
    const shown = document.querySelector('.to-text')?.textContent ?? '';
    expect(shown).toContain('Catabolic');
    expect(shown).not.toContain('Exergonic');
    expect(document.querySelector('.to-text')!.textContent!.startsWith('Catabolic reactions')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Hide it and write from memory' }));
    expect(screen.getByRole('heading', { name: 'Write the 2 you left out' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'catabolic' } });
    check();
    expect(score()).toBe('3 / 4');
    expect(screen.getByRole('heading', { name: '1 more this round. 1 to go.' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Show what's left" }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide it and rewrite' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'Endergonic' } });
    check();
    expect(screen.getByRole('heading', { name: 'Everything recalled, in 3 rounds.' })).toBeTruthy();
    // Only the first, cold try is saved as an attempt.
    expect(loadProgress(currentSetId()).attempts).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Recall another part' }));
    expect(screen.getByRole('heading', { name: 'What do you want to recall?' })).toBeTruthy();
    expect(within(await goStudy()).getByRole('button', { name: /^Recall/ }).textContent).toContain('best 50%');
  });

  it('recall can send what is left to a flashcards pass', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Recall');
    fireEvent.click((await screen.findAllByRole('button', { name: /terms$/ }))[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Skip to memory' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'Exergonic, anabolic, 2 ATP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    expect(document.querySelector('.recall .play-title')?.textContent).toBe(`3 / ${CARDS.length}`);
    fireEvent.click(screen.getByRole('button', { name: 'Study them as flashcards' }));
    expect(modeHeading('Flashcards')).toBeTruthy();
    // The pass holds only the cards left out; no card is marked known for it.
    expect(loadProgress(currentSetId()).known).toEqual([]);
    expect(count()).toBe(`1 of ${CARDS.length - 3}`);
    // The learner can go back to the whole set.
    fireEvent.click(screen.getByRole('button', { name: `Left out of Recall (${CARDS.length - 3})` }));
    expect(count()).toBe(`1 of ${CARDS.length}`);
  });

  it('recall on one part sends only that part\'s missed cards to flashcards, crediting no other part', async () => {
    installStudyFetch();
    await openSet();
    await goToMode('Recall');
    // Part 1 holds Exergonic, Catabolic, Endergonic and Anabolic.
    fireEvent.click((await screen.findAllByRole('button', { name: /terms$/ }))[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Skip to memory' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'Exergonic' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    fireEvent.click(screen.getByRole('button', { name: 'Study them as flashcards' }));
    expect(modeHeading('Flashcards')).toBeTruthy();
    expect(loadProgress(currentSetId()).known).toEqual([]);
    expect(count()).toBe('1 of 3');
  });

  it('types out an occlusion card label, not its hidden-image markdown', async () => {
    const occ = {
      id: 'card_occ',
      kind: 'definition',
      term: '![Hidden label](media:abc123xy#0.1,0.2,0.3,0.4)',
      definition: 'mitochondria',
      context: '',
      line: 3
    } as const;
    const other = { id: 'card_other', kind: 'definition', term: 'Nucleus', definition: 'holds DNA', context: '', line: 4 } as const;
    render(
      <Recall
        title="T"
        notes="## A\nx\n## B\ny"
        cards={[occ, other]}
        best={null}
        onChecked={() => {}}
        onStudyMissed={() => {}}
        onDraftChange={() => {}}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Skip to memory' }));
    fireEvent.change(screen.getByLabelText('Everything you remember'), { target: { value: 'Nucleus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check what I recalled' }));
    fireEvent.click(screen.getByRole('button', { name: "Show what's left" }));
    fireEvent.click(screen.getByRole('button', { name: 'Type them out first' }));
    expect(document.querySelector('.to-text')?.textContent).toBe('mitochondria');
  });

  it('resumes a recall draft in the section it was left in, even when headings repeat', async () => {
    const notes = ['# Title', '', '## Summary', 'Alpha means one.', 'Beta means two.', '', '## Summary', 'Gamma means three.', 'Delta means four.', ''].join('\n');
    const mk = (term: string, line: number) => ({ id: `card_${term}`, kind: 'definition', term, definition: `${term} def`, context: '', line }) as const;
    const cards = [mk('Alpha', 4), mk('Beta', 5), mk('Gamma', 8), mk('Delta', 9)];
    const draft = { sectionTitle: 'Summary', sectionStartLine: 7, text: 'Gamma', phase: 'write' as const, checks: 1, recalled: ['card_Gamma'] };
    render(
      <Recall title="T" notes={notes} cards={cards} best={null} onChecked={() => {}} onStudyMissed={() => {}} draft={draft} onDraftChange={() => {}} />
    );
    // Round 2 of the second Summary: Gamma recalled, only Delta left to write.
    await waitFor(() => expect(count()).toBe('1 of 2 recalled'));
    expect(screen.getByText('Write the 1 you left out')).toBeTruthy();
  });

  it('restarts a flashcards pass showing the front of the card', () => {
    const cards = (['Alpha', 'Beta', 'Gamma'] as const).map(
      (term) => ({ id: `card_${term.toLowerCase()}`, kind: 'definition', term, definition: `${term} def`, context: '', line: 1 }) as const
    );
    function Wrap() {
      const [known, setKnown] = useState<string[]>([]);
      const [learning, setLearning] = useState<string[]>([]);
      return (
        <Flashcards
          cards={cards}
          starred={[]}
          known={known}
          learning={learning}
          onSort={(id, pile) => {
            setKnown((k) => (pile === 'known' ? [...k.filter((x) => x !== id), id] : k.filter((x) => x !== id)));
            setLearning((l) => (pile === 'learning' ? [...l.filter((x) => x !== id), id] : l.filter((x) => x !== id)));
          }}
          onToggleStar={() => {}}
          onRestart={(k, l) => {
            setKnown(k);
            setLearning(l);
          }}
          order={{ card_beta: 0.1, card_alpha: 0.2, card_gamma: 0.3 }}
          onOrderChange={() => {}}
        />
      );
    }
    render(<Wrap />);
    // Shuffled order puts Beta first; sort it, then return to note order.
    fireEvent.keyDown(document.body, { key: '3' });
    setOption('Order', 'In order');
    // Alpha is first remaining again. Flip it, then Restart: Alpha comes
    // first again, but a fresh pass must show its front, not its answer.
    fireEvent.click(screen.getByRole('button', { name: /Flip card/ }));
    expect(screen.getByTestId('flash-announce').textContent).toBe('definition: Alpha def');
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Start the pass again' }));
    expect(screen.getByTestId('flash-announce').textContent).toBe('term: Alpha');
  });

  it('puts a card missing from the saved shuffle last, not first', () => {
    // A card added after the shuffle was saved has no rank. Rank 0 would put
    // it ahead of every shuffled card; it belongs at the end of the deck.
    const cards = (['Newcard', 'Beta', 'Alpha'] as const).map(
      (term) => ({ id: `card_${term.toLowerCase()}`, kind: 'definition', term, definition: `${term} def`, context: '', line: 1 }) as const
    );
    render(
      <Flashcards
        cards={cards}
        starred={[]}
        known={[]}
        learning={[]}
        onSort={() => {}}
        onToggleStar={() => {}}
        onRestart={() => {}}
        order={{ card_beta: 0.2, card_alpha: 0.1 }}
        onOrderChange={() => {}}
      />
    );
    expect(screen.getByRole('button', { name: 'Flip card' }).textContent).toContain('Alpha');
  });
});

describe('sets made only of cards', () => {
  it('offers the card modes only and edits cards, not notes', async () => {
    installStudyFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), {
      target: { value: '# Krebs\n\n- **ATP**: energy currency\n- **NADH**: electron carrier\n- **FADH2**: another carrier' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await pickSetMore('Edit as text');
    const modes = await goStudy();
    expect(within(modes).queryByText('Fill in blanks')).toBeNull();
    expect(within(modes).queryByText('Recall')).toBeNull();
    expect(within(modes).getByText('Flashcards')).toBeTruthy();
  });
});

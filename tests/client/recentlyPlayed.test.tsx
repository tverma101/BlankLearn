// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import MatchGame from '../../src/client/components/MatchGame';
import RecentlyPlayed from '../../src/client/components/RecentlyPlayed';
import { playedBefore } from '../../src/client/played';
import type { Quiz } from '../../src/client/quizzes';
import type { RecentQuiz } from '../../src/client/recent';
import { mergeProgress, progressFrom, saveProgress, withPlayed, type SetProgress } from '../../src/client/studyStore';
import { mergeSetProgress } from '../../src/client/sync/merge';

const set = (id: string, title: string) => ({ id, title, sourceMarkdown: '', difficulty: 45, blankCount: 0, updatedAt: 1, score: null }) as RecentQuiz;
const quiz = { id: 'quiz1', title: 'Cells quiz', sittings: [{ correct: 1, total: 4, at: 100 }, { correct: 3, total: 4, at: 500 }] } as Quiz;
const attempt = (mode: SetProgress['attempts'][number]['mode'], at: number, correct = 5) => ({ mode, at, correct, total: 8, missed: [] });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it('lists each mode, game and quiz once, as it last went, newest first', () => {
  const progress: Record<string, SetProgress> = {
    java: { ...progressFrom({ matchBest: 42 }), attempts: [attempt('sort', 200, 2), attempt('sort', 400, 7), attempt('notes', 300), attempt('arcade', 900), attempt('review', 950)], played: { match: 600 } },
    bio: { ...progressFrom({}), attempts: [attempt('learn', 700)], played: { flashcards: 50 } }
  };
  const rows = playedBefore([set('java', 'Java'), set('bio', 'Bio')], [quiz], (id) => progress[id]!);
  expect(rows.map((r) => [r.mode, r.title, r.result])).toEqual([
    ['learn', 'Bio', '5 of 8 right'],
    ['match', 'Java', 'best 4.2s'],
    ['quiz', 'Cells quiz', '3 of 4 right'],
    ['sort', 'Java', '7 of 8 right'],
    ['blanks', 'Java', '5 of 8 right'],
    ['flashcards', 'Bio', null]
  ]);
});

it('opens a game again from its row, and shows nothing before anything was played', () => {
  const onPlay = vi.fn();
  const view = render(<RecentlyPlayed sets={[set('java', 'Java')]} quizzes={[]} onPlay={onPlay} />);
  expect(view.container.innerHTML).toBe('');
  view.unmount();
  saveProgress('java', { ...progressFrom({}), attempts: [attempt('sort', Date.now())] });
  render(<RecentlyPlayed sets={[set('java', 'Java')]} quizzes={[]} onPlay={onPlay} />);
  expect(screen.getByText('Java · 5 of 8 right · Today')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Sort/ }));
  expect(onPlay).toHaveBeenCalledWith('java', 'sort');
});

it('hides all but five until asked', () => {
  saveProgress('java', { ...progressFrom({}), attempts: (['notes', 'learn', 'test', 'recall', 'sort', 'crossword'] as const).map((mode, i) => attempt(mode, i + 1)) });
  render(<RecentlyPlayed sets={[set('java', 'Java')]} quizzes={[]} onPlay={() => undefined} />);
  expect(screen.getAllByRole('listitem')).toHaveLength(5);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(6);
});

it('notes a finished round of Match even with the timer off', () => {
  const [onFinish, onPlayed] = [vi.fn(), vi.fn()];
  const cards = [1, 2].map((n) => ({ id: `c${n}`, term: `Term ${n}`, definition: `Meaning ${n}` })) as unknown as StudyCard[];
  render(<MatchGame cards={cards} best={null} bestFaceDown={null} onFinish={onFinish} onPlayed={onPlayed} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
  for (const text of ['Term 1', 'Meaning 1', 'Term 2', 'Meaning 2']) fireEvent.click(screen.getByText(text));
  expect(onPlayed).toHaveBeenCalledTimes(1);
  expect(onFinish).not.toHaveBeenCalled();
});

it('keeps the later play through saving, a backup and sync', () => {
  const older = withPlayed(progressFrom({}), 'match', 100);
  const newer = withPlayed(withPlayed(progressFrom({}), 'match', 300), 'flashcards', 200);
  expect(progressFrom(JSON.parse(JSON.stringify(newer))).played).toEqual({ match: 300, flashcards: 200 });
  expect(progressFrom({ played: { match: 'soon', sort: 5 } }).played).toBeUndefined();
  expect(mergeProgress(newer, older).played).toEqual({ match: 300, flashcards: 200 });
  expect(mergeSetProgress(null, { ...older }, { ...newer }).played).toEqual({ match: 300, flashcards: 200 });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { peekOf, plainWords } from '../../src/client/setPeek';
import Home, { type Today } from '../../src/client/components/Home';
import type { RecentQuiz } from '../../src/client/recent';
import { createQuiz, quizStore, type Quiz } from '../../src/client/quizzes';

afterEach(cleanup);

function renderHome(onMakeSet: () => Promise<void>, busy = false) {
  render(
    <Home
      sets={[]}
      openSetId={null}
      hidden={[]}
      draft="Mitochondria make ATP in cells."
      onDraft={() => {}}
      busy={busy}
      modKey="Ctrl"
      touch={false}
      today={null}
      welcome={null}
      onFiles={() => {}}
      onMakeSet={onMakeSet}
      onSaveNote={() => {}}
      onNewNote={() => {}}
      onAsk={() => {}}
      onAddSources={() => {}}
      onOpenSet={() => {}}
      onOpenNote={() => {}}
      onOpenQuiz={() => {}}
      onOpenDeck={() => {}}
      onOpenFolder={() => {}}
      onNotes={() => {}}
      onSets={() => {}}
      onClearRecent={() => {}}
      onSample={() => {}}
    />
  );
}

describe('Home Create set', () => {
  it('ignores a second click while the first create is still in flight', () => {
    const onMakeSet = vi.fn(async () => {});
    renderHome(onMakeSet);
    const button = screen.getByRole('button', { name: 'Create set' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onMakeSet).toHaveBeenCalledTimes(1);
  });

  it('does not create while a generation is already busy', () => {
    const onMakeSet = vi.fn(async () => {});
    renderHome(onMakeSet, true);
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(onMakeSet).not.toHaveBeenCalled();
  });
});

describe('Home Continue sheet', () => {
  const cardSet: RecentQuiz = {
    id: 'cards1',
    title: 'Imported cards',
    sourceMarkdown: '# Imported cards\n\n- **ATP**: energy currency\n- **NADH**: carrier\n',
    difficulty: 2,
    blankCount: 0,
    updatedAt: Date.now(),
    score: null
  };
  const proseSet: RecentQuiz = {
    ...cardSet,
    id: 'prose1',
    title: 'Krebs notes',
    sourceMarkdown: '# Krebs\n\nThe **Krebs cycle** turns twice per glucose.\n'
  };

  function renderContinue(set: RecentQuiz | RecentQuiz[], extra: { today?: Today; hidden?: string[]; onOpenSet?: (id: string) => void; onClearRecent?: (ids: string[]) => void } = {}) {
    const onOpenSetMode = vi.fn();
    render(
      <Home
        sets={[set].flat()}
        openSetId={null}
        hidden={extra.hidden ?? []}
        draft=""
        onDraft={() => {}}
        busy={false}
        modKey="Ctrl"
        touch={false}
        today={extra.today ?? null}
        welcome={null}
        onFiles={() => {}}
        onMakeSet={async () => {}}
        onSaveNote={() => {}}
        onNewNote={() => {}}
        onAsk={() => {}}
        onAddSources={() => {}}
        onOpenSet={extra.onOpenSet ?? (() => {})}
        onOpenSetMode={onOpenSetMode}
        onOpenNote={() => {}}
        onOpenQuiz={() => {}}
        onOpenDeck={() => {}}
        onOpenFolder={() => {}}
        onNotes={() => {}}
        onSets={() => {}}
        onClearRecent={extra.onClearRecent ?? (() => {})}
        onSample={() => {}}
      />
    );
    return onOpenSetMode;
  }

  it('a card-only set offers the card modes, not Fill in blanks or Recall', () => {
    renderContinue(cardSet);
    const chips = screen.getByRole('group', { name: 'Study Imported cards' });
    expect(chips.textContent).toContain('Flashcards');
    expect(chips.textContent).toContain('Learn');
    expect(chips.textContent).toContain('Test');
    expect(chips.textContent).not.toContain('Fill in blanks');
    expect(chips.textContent).not.toContain('Recall');
  });

  it('a quiz offers only taking it, no study modes or games', () => {
    const quiz = createQuiz({ title: 'Java Basics Quiz', questions: [{ prompt: 'Entry point?', choices: ['main', 'run'], answer: 0, why: '' }] }) as Quiz;
    renderContinue([]);
    const acts = screen.getByRole('group', { name: 'Study Java Basics Quiz' });
    expect(within(acts).getAllByRole('button').map((button) => button.textContent)).toEqual(['Take quiz']);
    quizStore.remove(quiz.id);
  });

  it('a prose set still offers every study mode', () => {
    renderContinue(proseSet);
    const chips = screen.getByRole('group', { name: 'Study Krebs notes' });
    expect(chips.textContent).toContain('Fill in blanks');
    expect(chips.textContent).toContain('Recall');
  });

  it('leads with the newest item and shows the others as tiles, without repeating it', () => {
    const onOpenSet = vi.fn();
    const onClearRecent = vi.fn();
    renderContinue([cardSet, { ...proseSet, updatedAt: cardSet.updatedAt - 1000 }], { onOpenSet, onClearRecent });
    expect(screen.getByRole('heading', { name: 'Continue: Imported cards' })).toBeTruthy();
    const recent = within(screen.getByRole('region', { name: 'Recent' }));
    expect(recent.queryByRole('button', { name: /Imported cards/ })).toBeNull();
    fireEvent.click(recent.getByRole('button', { name: /Krebs notes/ }));
    expect(onOpenSet).toHaveBeenCalledWith('prose1');
    fireEvent.click(screen.getByRole('button', { name: 'Imported cards' }));
    expect(onOpenSet).toHaveBeenLastCalledWith('cards1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(onClearRecent).toHaveBeenCalledWith(['cards1', 'prose1']);
  });

  it('Today asks for the review when something is due, and shows the goal when nothing is', () => {
    const onReview = vi.fn();
    const today: Today = { due: 12, questions: false, streak: 3, answered: 8, goal: 20, onReview };
    const onOpenSetMode = renderContinue(cardSet, { today });
    const panel = () => screen.getByRole('region', { name: 'Today' });
    expect(panel().textContent).toContain('12cards due · 3-day streak');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onOpenSetMode).not.toHaveBeenCalled();
    cleanup();
    const openMode = renderContinue(cardSet, { today: { ...today, due: 0 } });
    expect(panel().textContent).toContain('8of 20 answers today Nothing due');
    fireEvent.click(screen.getByRole('button', { name: 'Keep learning' }));
    expect(openMode).toHaveBeenCalledWith('cards1', 'learn');
  });
});

describe('what Home shows of a set', () => {
  const cards = [
    { id: 'a', term: '**ATP**' },
    { id: 'b', term: '$E = mc^2$' },
    { id: 'c', term: 'NADH' }
  ];

  it('counts sorted and mastered cards as known, and prints the first plain term still to learn', () => {
    expect(peekOf(cards, { known: [], mastery: {} })).toEqual({ total: 3, known: 0, term: 'ATP' });
    // A mark left behind by a deleted card is not counted.
    expect(peekOf(cards, { known: ['a', 'gone'], mastery: { b: 3, c: 1 } })).toEqual({ total: 3, known: 2, term: 'NADH' });
    expect(peekOf(cards, { known: ['a', 'b', 'c'], mastery: {} }, 240)).toEqual({ total: 240, known: 3, term: 'ATP' });
  });

  it('never prints math, code, a picture or a long phrase on the small card', () => {
    for (const term of ['$x$', '`let x`', '![leaf](blanklearn-media:1)', '\\frac', 'a'.repeat(49), ' ']) expect(plainWords(term)).toBeNull();
    expect(plainWords('**Krebs cycle**')).toBe('Krebs cycle');
  });
});

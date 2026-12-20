// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Home from '../../src/client/components/Home';
import type { RecentQuiz } from '../../src/client/recent';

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
      status={null}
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

describe('Home Continue card', () => {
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

  function renderContinue(set: RecentQuiz) {
    const onOpenSetMode = vi.fn();
    render(
      <Home
        sets={[set]}
        openSetId={null}
        hidden={[]}
        draft=""
        onDraft={() => {}}
        busy={false}
        modKey="Ctrl"
        touch={false}
        status={null}
        welcome={null}
        onFiles={() => {}}
        onMakeSet={async () => {}}
        onSaveNote={() => {}}
        onNewNote={() => {}}
        onAsk={() => {}}
        onAddSources={() => {}}
        onOpenSet={() => {}}
        onOpenSetMode={onOpenSetMode}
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

  it('a prose set still offers every study mode', () => {
    renderContinue(proseSet);
    const chips = screen.getByRole('group', { name: 'Study Krebs notes' });
    expect(chips.textContent).toContain('Fill in blanks');
    expect(chips.textContent).toContain('Recall');
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Home from '../../src/client/components/Home';

afterEach(cleanup);

function renderHome(onMakeSet: () => void, busy = false) {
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
      onFile={() => {}}
      onMakeSet={onMakeSet}
      onSaveNote={() => {}}
      onNewNote={() => {}}
      onMakeWithAi={() => {}}
      onAsk={() => {}}
      onImport={() => {}}
      onOpenSet={() => {}}
      onOpenNote={() => {}}
      onOpenQuiz={() => {}}
      onOpenDeck={() => {}}
      onOpenFolder={() => {}}
      onLibrary={() => {}}
      onClearRecent={() => {}}
      onSample={() => {}}
    />
  );
}

describe('Home Create set', () => {
  it('ignores a second click while the first create is still in flight', () => {
    const onMakeSet = vi.fn();
    renderHome(onMakeSet);
    const button = screen.getByRole('button', { name: 'Create set' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onMakeSet).toHaveBeenCalledTimes(1);
  });

  it('does not create while a generation is already busy', () => {
    const onMakeSet = vi.fn();
    renderHome(onMakeSet, true);
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(onMakeSet).not.toHaveBeenCalled();
  });
});

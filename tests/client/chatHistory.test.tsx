// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Assistant from '../../src/client/components/Assistant';
import { CONVERSATIONS_KEY } from '../../src/client/ai/conversations';
import type { AiSettings } from '../../src/client/ai/connections';

const AI: AiSettings = { connections: [], active: null };

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function renderPanel() {
  render(
    <Assistant
      sets={[]}
      contextSetId={null}
      ai={AI}
      onAiChange={() => {}}
      onManage={() => {}}
      onPrivacy={() => {}}
      onCreate={() => {}}
      onCreateSet={() => {}}
      onAddCards={() => {}}
      onClose={() => {}}
      request={null}
    />
  );
}

describe('conversation history panel', () => {
  it('keeps several threads and lets the learner reopen, rename, search and delete one', () => {
    const at = 1_700_000_000_000;
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([
        {
          id: 'cells',
          title: 'Cell biology',
          createdAt: at,
          updatedAt: at + 2,
          messages: [
            { role: 'user', content: 'What is a cell?', at },
            { role: 'assistant', content: 'The basic unit of life.', at: at + 1 }
          ]
        },
        {
          id: 'atp',
          title: 'ATP',
          createdAt: at,
          updatedAt: at,
          messages: [{ role: 'user', content: 'Where is ATP made?', at }]
        }
      ])
    );
    renderPanel();

    // The newest conversation opens first.
    expect(screen.getByText('The basic unit of life.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(screen.getByRole('region', { name: 'Conversations' })).toBeTruthy();

    // Reopen the older thread.
    const history = screen.getByRole('region', { name: 'Conversations' });
    fireEvent.click(within(history).getByText('ATP').closest('button')!);
    expect(screen.getByText('Where is ATP made?')).toBeTruthy();
    expect(screen.queryByText('The basic unit of life.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    // Search titles and message text.
    fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: 'basic unit' } });
    const found = screen.getByRole('region', { name: 'Conversations' });
    expect(within(found).getByText('Cell biology')).toBeTruthy();
    expect(within(found).queryByText('ATP')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: '' } });

    // Rename inline.
    fireEvent.click(screen.getByRole('button', { name: 'Rename ATP' }));
    const input = screen.getByLabelText('Conversation name');
    fireEvent.change(input, { target: { value: 'Energy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(within(screen.getByRole('region', { name: 'Conversations' })).getByText('Energy')).toBeTruthy();

    // Delete asks once, then removes only that thread.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Energy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Energy' }));
    expect(within(screen.getByRole('region', { name: 'Conversations' })).queryByText('Energy')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Conversations' })).getByText('Cell biology')).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Learn from '../../src/client/components/Learn';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { extractCards } from '../../src/core/facts';
import { checkLearnAnswer, learnRound } from '../../src/core/study';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);
const SOURCE = { sourceMarkdown: NOTES };

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

function installLearnFetch() {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push(url);
      if (url === '/api/learn/round') return fakeResponse(learnRound(CARDS, { mastery: body.mastery }, body.seed));
      if (url === '/api/learn/answer')
        return fakeResponse(checkLearnAnswer(CARDS, { mastery: body.mastery }, body.cardId, body.type, body.response, body.override));
      return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
    }),
  );
  return calls;
}

/** Learn beside fields that stand in for the Ask AI panel and Settings. */
async function renderLearn() {
  const listen = vi.spyOn(window, 'addEventListener');
  render(
    <>
      <Learn source={SOURCE} cards={CARDS} mastery={{}} onMastery={() => {}} />
      <aside className="assistant" aria-label="Ask AI">
        <textarea aria-label="Message" />
        <button type="button">Send</button>
      </aside>
      <input aria-label="Server address" />
      <div aria-label="Rich note" contentEditable suppressContentEditableWarning tabIndex={0} />
      <div role="dialog" aria-label="Dialog">
        <button type="button">Close</button>
      </div>
    </>,
  );
  expect(await screen.findByText(/Pick the term/)).toBeTruthy();
  // The shortcut listener is attached in a passive effect, which can run after
  // the question is on screen; wait for it so key presses aren't raced.
  await waitFor(() => expect(listen.mock.calls.some(([type]) => type === 'keydown')).toBe(true));
  listen.mockRestore();
}

const answers = (calls: string[]) => calls.filter((url) => url === '/api/learn/answer').length;

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => cleanup());

describe('learn shortcuts (#214)', () => {
  it('ignores digits typed in Ask AI, other fields, content-editable areas and other panels', async () => {
    const calls = installLearnFetch();
    await renderLearn();
    for (const target of [
      screen.getByLabelText('Message'),
      screen.getByRole('button', { name: 'Send' }),
      screen.getByLabelText('Server address'),
      screen.getByLabelText('Rich note'),
      screen.getByRole('button', { name: 'Close' }),
    ]) {
      await act(async () => {
        fireEvent.keyDown(target, { key: '1' });
      });
    }
    expect(answers(calls)).toBe(0);
    expect(screen.getAllByRole('radio').every((r) => !(r as HTMLButtonElement).disabled)).toBe(true);
  });

  it('still picks a choice from the page body', async () => {
    const calls = installLearnFetch();
    await renderLearn();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: '1' });
    });
    expect(answers(calls)).toBe(1);
    expect(await screen.findByText(/was the answer|Right\./)).toBeTruthy();
  });

  it('still picks a choice with focus on the question', async () => {
    const calls = installLearnFetch();
    await renderLearn();
    const option = screen.getAllByRole('radio')[1]!;
    option.focus();
    await act(async () => {
      fireEvent.keyDown(option, { key: '2' });
    });
    expect(answers(calls)).toBe(1);
    expect(option.getAttribute('aria-checked')).toBe('true');
  });
});

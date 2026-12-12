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

  it('lands focus on the next prompt after Continue, not on the page body', async () => {
    installLearnFetch();
    await renderLearn();
    for (let round = 0; round < 6; round += 1) {
      const before = (document.querySelector('.learn-prompt') as HTMLElement).textContent;
      if (screen.queryAllByRole('radio').length > 0) {
        await act(async () => {
          fireEvent.keyDown(document.body, { key: '1' });
        });
      } else {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'wrong' } });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
        });
      }
      fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
      await waitFor(() => expect((document.querySelector('.learn-prompt') as HTMLElement).textContent).not.toBe(before));
      if (screen.queryAllByRole('radio').length > 0) {
        await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.learn-prompt')));
        return;
      }
      // A written question keeps its existing landing spot; move on to find a choice one.
      expect(document.activeElement).toBe(screen.getByRole('textbox'));
    }
    throw new Error('no choice question followed a Continue in six rounds');
  });

  it('makes the choice radios one tab stop with arrow-key movement that does not answer', async () => {
    const calls = installLearnFetch();
    await renderLearn();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.tabIndex)).toEqual([0, ...radios.slice(1).map(() => -1)]);
    radios[0]!.focus();
    await act(async () => {
      fireEvent.keyDown(radios[0], { key: 'ArrowDown' });
    });
    expect(document.activeElement).toBe(radios[1]);
    expect(answers(calls)).toBe(0);
    await act(async () => {
      fireEvent.keyDown(radios[1], { key: 'ArrowUp' });
    });
    expect(document.activeElement).toBe(radios[0]);
    await act(async () => {
      fireEvent.keyDown(radios[0], { key: 'End' });
    });
    expect(document.activeElement).toBe(radios.at(-1));
    expect(radios.at(-1)!.tabIndex).toBe(0);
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

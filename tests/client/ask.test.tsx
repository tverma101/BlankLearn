// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardContext, EXPLAIN_CARD, missContext, missesContext, WHY_WRONG, withContext } from '../../src/client/ai/ask';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import Assistant from '../../src/client/components/Assistant';
import Flashcards from '../../src/client/components/Flashcards';
import Learn from '../../src/client/components/Learn';
import PracticeTest from '../../src/client/components/PracticeTest';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { extractCards } from '../../src/core/facts';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../../src/core/study';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);
const KEY = 'sk-test-abcdef1234567890';

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}
function sse(text: string): Response {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(payload)), c.close()) }), { status: 200 });
}

function installFetch() {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      if (url.startsWith('https://api.openai.com/')) return sse('Because…');
      switch (url) {
        case '/api/test':
          return fakeResponse(buildTest(CARDS, body.config, body.seed));
        case '/api/test/grade':
          return fakeResponse(gradeTest(CARDS, body.config, body.seed, body.answers));
        case '/api/learn/round':
          return fakeResponse(learnRound(CARDS, { mastery: body.mastery }, body.seed));
        case '/api/learn/answer':
          return fakeResponse(checkLearnAnswer(CARDS, { mastery: body.mastery }, body.cardId, body.type, body.response, body.override));
        default:
          return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      }
    })
  );
  return calls;
}

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
});
afterEach(cleanup);

describe('asking AI from a study screen', () => {
  it('names what each context sends', () => {
    const card = CARDS[0]!;
    expect(cardContext(card).label).toMatch(/^Card: /);
    expect(cardContext(card).text).toContain(card.term);
    const miss = missContext({ prompt: 'Makes ATP', response: '', expected: 'Mitochondria', context: 'The mitochondria makes ATP.' });
    expect(miss.label).toBe('Your answer to: Makes ATP');
    expect(miss.text).toBe('Question: Makes ATP\nMy answer: (left blank)\nCorrect answer: Mitochondria\nFrom my notes: The mitochondria makes ATP.');
    expect(missesContext([{ term: 'A', definition: 'a' }]).label).toBe('1 missed card');
    expect(withContext('  Why?  ', miss)).toBe(`Why?\n\n${miss.text}`);
    expect(withContext('', miss)).toBe(miss.text);
    expect(withContext('Hi', null)).toBe('Hi');
  });

  it('flashcards: Explain this card hands over the card', () => {
    const onAsk = vi.fn();
    render(<Flashcards cards={CARDS} starred={[]} known={[]} learning={[]} onSort={() => {}} onToggleStar={() => {}} onRestart={() => {}} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: 'Explain this card' }));
    const [question, context] = onAsk.mock.calls[0]!;
    expect(question).toBe(EXPLAIN_CARD);
    expect(context.label).toMatch(/^Card: /);
    expect(CARDS.some((c) => context.text.includes(c.term))).toBe(true);
  });

  it('learn: Why was I wrong? hands over the question, the answer given and the right one', async () => {
    installFetch();
    const onAsk = vi.fn();
    render(<Learn source={{ sourceMarkdown: NOTES }} cards={CARDS} mastery={{}} onMastery={() => {}} onAsk={onAsk} />);
    await screen.findByText(/Pick the term/);
    const prompt = document.getElementById('learn-prompt')?.textContent ?? '';
    const right = CARDS.find((c) => prompt.includes(c.definition.replace(/\\_\\_\\_\\_/g, '').replace(/\*\*/g, '').trim().slice(0, 12)))!;
    const wrong = screen.getAllByRole('radio').find((r) => !r.textContent?.includes(right.term.replace(/\*\*/g, '')))!;
    const picked = wrong.textContent!.slice(1); // drop the option number
    await act(async () => {
      fireEvent.click(wrong);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Why was I wrong?' }));
    const [question, context] = onAsk.mock.calls[0]!;
    expect(question).toBe(WHY_WRONG);
    expect(context.text).toContain(`My answer: ${picked}`);
    expect(context.text).toContain(`Correct answer: ${right.term}`);
  });

  it('test: Why was I wrong? appears on each missed question', async () => {
    installFetch();
    const onAsk = vi.fn();
    render(<PracticeTest source={{ sourceMarkdown: NOTES }} cardCount={CARDS.length} onGraded={() => {}} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit anyway' })); // nothing answered: every question is missed
    });
    const asks = await screen.findAllByRole('button', { name: 'Why was I wrong?' });
    expect(asks.length).toBeGreaterThan(0);
    fireEvent.click(asks[0]!);
    const [question, context] = onAsk.mock.calls[0]!;
    expect(question).toBe(WHY_WRONG);
    expect(context.text).toMatch(/^Question: .+\nMy answer: \(left blank\)\nCorrect answer: .+/);
  });

  it('Ask AI shows what will be sent as removable chips, and sends nothing until asked', async () => {
    const calls = installFetch();
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
    const set = { id: 'set1', title: 'Cell biology', sourceMarkdown: NOTES };
    const props = {
      sets: [set],
      contextSetId: null,
      ai,
      onAiChange: () => {},
      onManage: () => {},
      onPrivacy: () => {},
      onCreate: () => {},
      onCreateSet: () => {},
      onAddCards: () => {},
      onClose: () => {}
    };
    const miss = missContext({ prompt: 'Makes ATP', response: 'Ribosome', expected: 'Mitochondria' });
    const { rerender } = render(<Assistant {...props} request={{ id: 1, text: WHY_WRONG, setId: 'set1', context: miss }} />);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe(WHY_WRONG);
    const chips = within(screen.getByRole('list', { name: 'Sent with your message' }));
    expect(chips.getAllByRole('listitem').map((li) => li.querySelector('.as-chip-text')?.textContent)).toEqual([
      'Notes: Cell biology',
      'Your answer to: Makes ATP'
    ]);
    expect(calls.some((c) => c.url.startsWith('https://api.openai.com/'))).toBe(false);

    // Drop the notes, keep the answer, then send.
    fireEvent.click(chips.getByRole('button', { name: "Don't send the notes “Cell biology”" }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    const sent = calls.find((c) => c.url.startsWith('https://api.openai.com/'))!.body;
    expect(sent.messages.at(-1).content).toBe(`${WHY_WRONG}\n\n${miss.text}`);
    expect(sent.messages[0].content).not.toContain('<notes>');
    expect(screen.queryByRole('list', { name: 'Sent with your message' })).toBeNull();

    // A second request: remove the answer chip, and only the words go.
    rerender(<Assistant {...props} request={{ id: 2, text: 'Explain again', setId: null, context: miss }} />);
    fireEvent.click(screen.getByRole('button', { name: `Don't send ${miss.label}` }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    const second = calls.filter((c) => c.url.startsWith('https://api.openai.com/')).at(-1)!.body;
    expect(second.messages.at(-1).content).toBe('Explain again');
  });
});

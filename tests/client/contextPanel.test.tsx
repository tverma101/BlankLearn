// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATIONS_KEY } from '../../src/client/ai/conversations';
import { newConnection, pickModel, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import Assistant from '../../src/client/components/Assistant';

const KEY = '[REDACTED]';
const SET = { id: 'set1', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n' };

function props(context = 200_000) {
  setApiKey('openai', KEY);
  const conn = { ...pickModel(newConnection('openai', []), 'gpt-4.1-mini'), models: [{ id: 'gpt-4.1-mini', context }] };
  const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
  return {
    sets: [SET],
    contextSetId: '' as string | null,
    ai,
    onAiChange: () => {},
    onManage: () => {},
    onPrivacy: () => {},
    onCreateSet: () => {},
    onAddCards: () => {},
    onClose: () => {},
    request: null
  };
}

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
});
afterEach(cleanup);

describe('when a request cannot fit the model', () => {
  it('stops the send with one short human message and no numbers', () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    // Many large turns: the request cannot fit a 5,000-window model.
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 ? ('assistant' as const) : ('user' as const),
      content: 'word '.repeat(4_000),
      at: i + 1
    }));
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify([{ id: 'conv0001', title: 'Earlier conversation', createdAt: 1, updatedAt: 2, messages: history }]));
    render(<Assistant {...props(5000)} contextSetId="set1" />);
    expect(screen.getByText(/This is too long for/)).toBeTruthy();
    expect(screen.getByText(/Remove an attachment or start a new chat\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\d[\d,]*\s*(tokens|k tokens|\$)/);
    expect(document.body.textContent).not.toContain('Send anyway');
    expect(document.body.textContent).not.toContain('could cost');
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(send);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends at once: there is no estimate line and no cost confirmation', async () => {
    const sent: any[] = [];
    const sse = (chunks: string[]) =>
      new Response(
        new ReadableStream({
          start: (c) => (chunks.forEach((x) => c.enqueue(new TextEncoder().encode(x))), c.close())
        }),
        { status: 200 }
      );
    const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return sse([data({ choices: [{ index: 0, delta: { content: 'Sure.' } }] }), data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
      })
    );
    render(<Assistant {...props()} />);
    expect(document.body.textContent).not.toMatch(/could cost|Send anyway|tokens|est\.? \$|per M/);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    await screen.findByText('Sure.');
    expect(sent).toHaveLength(1);
    expect(sent[0].messages.at(-1)).toMatchObject({ role: 'user', content: 'Hello' });
  });
});

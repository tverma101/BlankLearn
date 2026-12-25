// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, getApiKey, setApiKey } from '../../src/client/ai/keyStore';
import AiConnections, { KeyForm } from '../../src/client/components/AiConnections';

beforeEach(() => forgetAllKeys());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A provider that accepts the request and then never answers. */
function hangingFetch() {
  vi.stubGlobal(
    'fetch',
    (_url: unknown, init?: { signal?: AbortSignal | null }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      })
  );
}

function renderConnections() {
  const conn = newConnection('openai', []);
  setApiKey(conn.id, 'sk-testkey123456');
  const initial: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
  const Wrapper = () => {
    const [ai, setAi] = useState(initial);
    return <AiConnections ai={ai} onChange={setAi} />;
  };
  render(<Wrapper />);
  fireEvent.click(screen.getByRole('button', { name: /^OpenAI/ }));
}

it('does not carry an unsaved key draft into another connection', () => {
  const openai = newConnection('openai', []);
  const anthropic = newConnection('anthropic', [openai]);
  const { rerender } = render(<KeyForm connection={openai} />);
  fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: 'sk-openai-secret' } });

  rerender(<KeyForm connection={anthropic} />);

  expect((screen.getByLabelText('Claude API key') as HTMLInputElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
  expect(getApiKey(anthropic.id)).toBe('');
  expect(getApiKey(openai.id)).toBe('');
});

it('times out a connection test against a provider that never replies', async () => {
  hangingFetch();
  renderConnections();
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Test' }));
  expect(screen.getByText('Testing…')).toBeTruthy();
  await act(async () => {
    vi.advanceTimersByTime(90_000);
  });
  expect(screen.getByText(/timed out/)).toBeTruthy();
});

it('times out loading models against a provider that never replies', async () => {
  hangingFetch();
  renderConnections();
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Change model' }));
  fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
  expect(screen.getByText('Loading models…')).toBeTruthy();
  await act(async () => {
    vi.advanceTimersByTime(30_000);
  });
  expect(screen.getByText(/timed out/)).toBeTruthy();
});

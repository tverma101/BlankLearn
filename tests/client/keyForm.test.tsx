// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { newConnection } from '../../src/client/ai/connections';
import { forgetAllKeys, getApiKey } from '../../src/client/ai/keyStore';
import { KeyForm } from '../../src/client/components/AiConnections';

beforeEach(() => forgetAllKeys());
afterEach(cleanup);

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

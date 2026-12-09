// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Assistant from '../../src/client/components/Assistant';
import { newConnection, type AiConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';

const KEY = 'sk-test-context-1234567890';

function settings(models: AiConnection['models']): AiSettings {
  const conn: AiConnection = { ...newConnection('openai', []), models };
  return { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
}

const props = (ai: AiSettings) => ({
  sets: [],
  contextSetId: null,
  ai,
  onAiChange: () => {},
  onManage: () => {},
  onPrivacy: () => {},
  onCreate: () => {},
  onCreateSet: () => {},
  onAddCards: () => {},
  onClose: () => {},
  request: null
});

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  setApiKey('openai', KEY);
});
afterEach(cleanup);

describe('Ask composer context meter', () => {
  it('names the exact notes section a fitting request leaves out, without sending it', () => {
    const conn = newConnection('openai', []);
    const notes = `# Cells\n\n${'mitochondria make atp '.repeat(1_000)}`;
    render(
      <Assistant
        {...props(settings([{ id: conn.defaultModel, context: 5_000 }]))}
        sets={[{ id: 'aaaa1111', title: 'Cells', sourceMarkdown: notes }]}
        contextSetId="aaaa1111"
        maxOutputTokens={2_048}
      />
    );
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Explain cells' } });
    expect(screen.getByText(/max output tokens/)).toBeTruthy();
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toMatch(/over .*window/);
    expect(alert).toContain('To fit, remove');
    expect(alert).toContain('notes “Cells”');
    expect(alert).toContain('Nothing is removed or sent automatically');
    expect(alert).not.toContain('Nothing is being removed automatically');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks for a second confirmation when the estimated maximum cost passes the threshold', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const conn = newConnection('openai', []);
    render(
      <Assistant
        {...props(settings([{ id: conn.defaultModel, context: 200_000, priceIn: 100, priceOut: 100 }]))}
        maxOutputTokens={4_096}
        costWarnUsd={0.01}
      />
    );
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Explain cells' } });
    expect(screen.getByRole('status').textContent).toMatch(/could cost up to/);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send anyway' })).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

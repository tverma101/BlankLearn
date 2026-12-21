// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseChatChoice } from '../../src/client/ai/chat';
import { describeModel, modelBadges, newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import Assistant from '../../src/client/components/Assistant';
import ModelPicker from '../../src/client/components/ModelPicker';

const KEY = 'sk-test-1234567890abcdef';

function settings(): AiSettings {
  const open = { ...newConnection('openrouter', []), name: 'Router', picked: ['a/cheap', 'b/big'], defaultModel: 'b/big' };
  open.models = [
    { id: 'a/cheap', context: 32_000, priceIn: 0.15, priceOut: 0.6 },
    { id: 'b/big', context: 200_000, tools: true, priceIn: 0, priceOut: 0 }
  ];
  const local = { ...newConnection('custom', [open]), name: 'Home box', picked: ['llama3.2'], defaultModel: 'llama3.2' };
  return { connections: [open, local], active: { connectionId: open.id, model: 'b/big' } };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  forgetAllKeys();
});

describe('model picker', () => {
  it('badges models from the cached provider details', () => {
    expect(modelBadges({ id: 'x', context: 128_000, tools: true, priceIn: 0.4, priceOut: 1.6 })).toEqual(['128k ctx', 'tools', '$0.4/$1.6 per M']);
    expect(modelBadges({ id: 'x', priceIn: 0, priceOut: 0 })).toEqual(['free']);
    expect(modelBadges(undefined)).toEqual([]);
    expect(describeModel({ id: 'x', context: 8000, tools: true })).toBe('8k ctx · tools');
  });

  it('shows the model by a readable name (full id in the tooltip), groups by connection with the default first, and works by keyboard', () => {
    const onChange = vi.fn();
    const ai = settings();
    render(<ModelPicker ai={ai} value={{ connectionId: 'openrouter', model: 'b/big' }} onChange={onChange} onManage={() => {}} />);
    const box = screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement;
    expect(box.value).toBe('Big');
    expect(box.title).toBe('Router › b/big');
    fireEvent.focus(box);
    const list = within(screen.getByRole('listbox', { name: 'Model' }));
    expect(list.getAllByRole('option').map((o) => o.querySelector('.combo-label')?.textContent)).toEqual([
      'b/big',
      'a/cheap',
      'llama3.2',
      'Add or manage models…'
    ]);
    expect(screen.getByText('Router · OpenRouter (not set up)')).toBeTruthy(); // no key in this tab yet
    expect(screen.getByText('Home box · Local server')).toBeTruthy(); // a local server needs none
    const big = list.getAllByRole('option')[0] as HTMLElement;
    // No token counts or prices in the picker: only whether the model can use tools.
    expect([...big.querySelectorAll('.combo-badge')].map((b) => b.textContent)).toEqual(['tools']);
    const cheap = list.getAllByRole('option')[1] as HTMLElement;
    expect([...cheap.querySelectorAll('.combo-badge')].map((b) => b.textContent)).toEqual([]);
    expect(document.body.textContent).not.toMatch(/ctx|per M|\$\d/);
    // Typing a connection name filters to its models; arrows and Enter choose.
    fireEvent.change(box, { target: { value: 'home' } });
    expect(list.getAllByRole('option').map((o) => o.querySelector('.combo-label')?.textContent)).toEqual(['llama3.2', 'Add or manage models…']);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith({ connectionId: 'custom', model: 'llama3.2' });
    fireEvent.focus(box);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('finds a model by the friendly name the closed box shows', () => {
    const onChange = vi.fn();
    const ai = settings();
    ai.connections[0]!.picked = [...ai.connections[0]!.picked, 'claude-sonnet-5-5'];
    render(<ModelPicker ai={ai} value={{ connectionId: 'openrouter', model: 'b/big' }} onChange={onChange} onManage={() => {}} />);
    const box = screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Claude Sonnet 5.5' } });
    const list = within(screen.getByRole('listbox', { name: 'Model' }));
    expect(list.getAllByRole('option').map((o) => o.querySelector('.combo-label')?.textContent)).toEqual(['claude-sonnet-5-5', 'Add or manage models…']);
  });

  it('remembers the pick for this chat only, falls back with a notice, and forgets it on a new chat', () => {
    setApiKey('openrouter', KEY);
    const ai = settings();
    const onAiChange = vi.fn();
    const props = {
      sets: [],
      contextSetId: null,
      onAiChange,
      onManage: () => {},
      onPrivacy: () => {},
      onCreateSet: () => {},
      onAddCards: () => {},
      onClose: () => {},
      request: null
    };
    render(<Assistant {...props} ai={ai} />);
    const box = screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement;
    expect(box.value).toBe('Big');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'cheap' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('Cheap');
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
    expect(onAiChange).not.toHaveBeenCalled(); // Settings keeps its default
    expect(parseChatChoice(localStorage.getItem('blanklearn:chat-model:v1'))).toEqual({ connectionId: 'openrouter', model: 'a/cheap' });
    const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? '')).join('\n');
    expect(stored).toContain('a/cheap');
    expect(stored).not.toContain(KEY);

    // Reopened later, the chat keeps its model.
    cleanup();
    render(<Assistant {...props} ai={ai} />);
    expect((screen.getByRole('combobox', { name: 'Model' }) as HTMLInputElement).value).toBe('Cheap');

    // Its connection switched off: say so, and use the next one rather than failing on send.
    cleanup();
    const off = { ...ai, connections: ai.connections.map((c) => (c.id === 'openrouter' ? { ...c, disabled: true } : c)) };
    render(<Assistant {...props} ai={off} />);
    expect(screen.getByRole('status').textContent).toMatch(/isn't available any more, so it uses Home box › llama3\.2/);
    expect(parseChatChoice('{"connectionId":"BAD ID","model":"m"}')).toBeNull();
  });
});

it('identifies current zero token prices but never advertises cached or missing models as free', () => {
  const ai = settings();
  ai.connections[0]!.fetchedAt = Date.now();
  ai.connections[0]!.picked.push('old/free');
  render(<ModelPicker ai={ai} value={{ connectionId: 'openrouter', model: 'b/big' }} onChange={() => {}} onManage={() => {}} />);
  fireEvent.focus(screen.getByRole('combobox', { name: 'Model' }));
  expect(screen.getByRole('option', { name: /b\/big/ }).textContent).toContain('zero token cost');
  expect(screen.getByRole('option', { name: /old\/free/ }).textContent).toContain('Not in latest list');
  expect(screen.getByRole('option', { name: /old\/free/ }).textContent).not.toContain('zero token cost');
});

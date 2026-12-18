// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newConnection, parseAiSettings, type AiSettings } from '../../src/client/ai/connections';
import { listModels, streamChat, type ModelInfo } from '../../src/client/ai/providers';
import AiConnections from '../../src/client/components/AiConnections';

vi.mock('../../src/client/ai/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/client/ai/providers')>(),
  listModels: vi.fn(),
  streamChat: vi.fn()
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const oldUrl = 'http://127.0.0.1:4319/v1';
const newUrl = 'http://127.0.0.1:9/v1';
const initial = (): AiSettings => ({
  connections: [{
    ...newConnection('custom', []),
    baseUrl: oldUrl,
    picked: ['llama3.2', 'old-model'],
    defaultModel: 'old-model',
    models: [{ id: 'old-model' }, { id: 'old-unpicked' }],
    fetchedAt: 100,
    test: { state: 'ok', message: 'Connected: old-model replied.', at: 100 }
  }],
  active: { connectionId: 'custom', model: 'old-model' }
});

function mount(start = initial()) {
  let saved = start;
  function Harness() {
    const [ai, setAi] = useState(saved);
    const [visible, setVisible] = useState(true);
    return <><button onClick={() => setVisible(!visible)}>Toggle settings</button>
      {visible && <AiConnections ai={ai} onChange={(next) => { saved = next; setAi(next); }} />}</>;
  }
  const view = render(<Harness />);
  return { read: () => saved, unmount: view.unmount };
}

const editServer = (value: string) => fireEvent.change(screen.getByLabelText('Server'), { target: { value } });

describe('Changing the AI server address', () => {
  it('clears the previous server data and keeps it cleared after reloading and a failed model load', async () => {
    const view = mount();
    expect(screen.getByText(/Connected: old-model replied/)).toBeTruthy();
    expect(screen.getByText('old-unpicked')).toBeTruthy();
    editServer(newUrl);
    expect(screen.queryByText(/Connected: old-model replied/)).toBeNull();
    expect(screen.queryByText('old-unpicked')).toBeNull();
    expect(screen.queryByText('old-model')).toBeNull();
    const saved = view.read();
    expect(saved.connections[0]).toMatchObject({
      baseUrl: newUrl, models: [], fetchedAt: null, test: null,
      picked: ['llama3.2'], defaultModel: 'llama3.2'
    });
    expect(saved.active).toEqual({ connectionId: 'custom', model: 'llama3.2' });
    view.unmount();

    const reloaded = mount(parseAiSettings(JSON.parse(JSON.stringify(saved))));
    vi.mocked(listModels).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    expect(await screen.findByText('Loading models failed.')).toBeTruthy();
    expect(reloaded.read().connections[0]).toMatchObject({ models: [], test: null });
    reloaded.unmount();
    mount(parseAiSettings(JSON.parse(JSON.stringify(reloaded.read()))));
    expect(screen.queryByText(/Connected: old-model replied/)).toBeNull();
    expect(screen.queryByText('old-model')).toBeNull();
  });

  it('ignores a pending model list from the previous address and can load the new server', async () => {
    const view = mount();
    let finish!: (models: ModelInfo[]) => void;
    vi.mocked(listModels).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
    editServer(newUrl);
    vi.mocked(listModels).mockResolvedValueOnce([{ id: 'new-model' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    expect(await screen.findByText('new-model')).toBeTruthy();
    await act(async () => finish([{ id: 'stale-model' }]));
    expect(view.read().connections[0]?.models).toEqual([{ id: 'new-model' }]);
    expect(screen.queryByText('stale-model')).toBeNull();
  });

  it('ignores a pending connection test after changing away and back to the same URL', async () => {
    const view = mount();
    let finish!: () => void;
    vi.mocked(streamChat).mockImplementationOnce(async function* () {
      await new Promise<void>((resolve) => { finish = resolve; });
      yield 'OK';
    });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    editServer(newUrl);
    editServer(oldUrl);
    await act(async () => finish());
    // The saved result for this address is back; the abandoned test did not replace it.
    expect(view.read().connections[0]?.test).toEqual(initial().connections[0]?.test);
    vi.mocked(streamChat).mockImplementationOnce(async function* () { yield 'OK'; });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(view.read().connections[0]?.test?.at).not.toBe(100));
  });

  it('restores models, picks, test and active model after a typo is deleted', () => {
    const view = mount();
    editServer(`${oldUrl}x`);
    expect(view.read().connections[0]?.picked).toEqual(['llama3.2']);
    editServer(oldUrl);
    expect(view.read()).toEqual(initial());
    expect(screen.getByText(/Connected: old-model replied/)).toBeTruthy();
  });

  it('keeps each address separately when switching back and forth', async () => {
    const view = mount();
    editServer(newUrl);
    vi.mocked(listModels).mockResolvedValueOnce([{ id: 'new-model' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    expect(await screen.findByText('new-model')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'new-model' }));
    const onNew = view.read();
    editServer(oldUrl);
    expect(view.read()).toEqual(initial());
    editServer(newUrl);
    expect(view.read().connections[0]).toEqual(onNew.connections[0]);
    expect(view.read().active).toEqual({ connectionId: 'custom', model: 'llama3.2' });
  });

  it('does not clear data for an unchanged address or disturb another active connection', () => {
    const start = initial();
    const other = newConnection('openai', start.connections);
    start.connections.push(other);
    start.active = { connectionId: other.id, model: other.defaultModel };
    const view = mount(start);
    editServer(` ${oldUrl} `);
    expect(view.read()).toEqual(start);
    editServer(newUrl);
    expect(view.read().connections[1]).toEqual(other);
    expect(view.read().active).toEqual(start.active);
  });
});

it('cannot overwrite new settings from an unmounted probe', async () => {
  const view = mount();
  let finish!: (models: ModelInfo[]) => void;
  vi.mocked(listModels).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  const toggle = screen.getByRole('button', { name: 'Toggle settings' });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  editServer(newUrl);
  await act(async () => finish([{ id: 'stale-model' }]));
  expect(view.read().connections[0]).toMatchObject({baseUrl: newUrl, models: []});
});

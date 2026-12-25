// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONNECTIONS, newConnection, parseAiSettings, type AiSettings } from '../../src/client/ai/connections';
import { listModels, streamChat, type ModelInfo } from '../../src/client/ai/providers';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import AiConnections from '../../src/client/components/AiConnections';

vi.mock('../../src/client/ai/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/client/ai/providers')>(),
  listModels: vi.fn(),
  streamChat: vi.fn()
}));

afterEach(() => {
  cleanup();
  forgetAllKeys();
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

/** Shows the first connection opened, with its models. */
function mount(start = initial()) {
  let saved = start;
  function Harness() {
    const [ai, setAi] = useState(saved);
    const [visible, setVisible] = useState(true);
    return <><button onClick={() => setVisible(!visible)}>Toggle settings</button>
      {visible && <AiConnections ai={ai} onChange={(next) => { saved = next; setAi(next); }} />}</>;
  }
  const view = render(<Harness />);
  fireEvent.click(view.container.querySelector('.conn-tile')!);
  const change = screen.queryByRole('button', { name: 'Change model' });
  if (change) fireEvent.click(change);
  return { read: () => saved, unmount: view.unmount };
}

const editServer = (value: string) => fireEvent.change(screen.getByLabelText('Server'), { target: { value } });

it('opens a new connection that needs a key, on its key, also when it fills all slots', () => {
  const connections: AiSettings['connections'] = [];
  for (let i = 0; i < MAX_CONNECTIONS - 1; i++) connections.push(newConnection('openai', connections));
  mount({ connections, active: null });
  fireEvent.click(screen.getByRole('button', { name: 'Add another AI' }));
  const tile = screen.getByRole('button', { name: 'Claude' });
  tile.focus();
  fireEvent.click(tile);
  expect(screen.queryByRole('button', { name: 'Add another AI' })).toBeNull();
  expect(document.activeElement).toBe(screen.getAllByLabelText('Claude API key').at(-1));
});

it('keeps a connection closed until pressed, and one open at a time', () => {
  const kilo = { ...newConnection('kilo', []), models: [{ id: 'some/model' }] };
  const groq = newConnection('groq', [kilo]);
  vi.mocked(listModels).mockResolvedValue([]);
  render(<AiConnections ai={{ connections: [kilo, groq], active: { connectionId: 'kilo', model: kilo.defaultModel } }} onChange={() => {}} />);
  const tile = (name: RegExp) => screen.getByRole('button', { name });
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Kilo Ready · default', 'Groq Needs a key', 'Add another AI']);
  fireEvent.click(tile(/^Kilo/));
  expect(screen.getByRole('switch', { name: 'Use Kilo' })).toBeTruthy();
  // The models wait behind Change.
  expect(screen.queryByRole('list', { name: 'Kilo models' })).toBeNull();
  fireEvent.click(tile(/^Groq/));
  expect([tile(/^Kilo/), tile(/^Groq/)].map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  // Without a key there is only the key to ask for.
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('button', { name: 'Use key' })).toBeTruthy();
});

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

it('automatically loads the public live catalogue and keeps manual picks without advertising stale ones as free', async () => {
  const router = { ...newConnection('openrouter', []), picked: ['old/free'], defaultModel: 'old/free',
    models: [{ id: 'old/free', priceIn: 0, priceOut: 0 }], fetchedAt: 100 };
  vi.mocked(listModels).mockResolvedValueOnce([
    { id: 'live/free', priceIn: 0, priceOut: 0 },
    { id: 'live/paid', priceIn: 0, priceOut: 0.1 },
    { id: 'live/unknown' }
  ]);
  setApiKey(router.id, 'dummy-key');
  const view = mount({ connections: [router], active: { connectionId: router.id, model: 'old/free' } });
  expect(await screen.findByText('live/free')).toBeTruthy();
  expect(listModels).toHaveBeenCalledTimes(1);
  expect(listModels).toHaveBeenCalledWith('openrouter', 'dummy-key', '', expect.any(AbortSignal));
  expect(screen.getByText('Not in latest list')).toBeTruthy();
  expect(view.read().active?.model).toBe('old/free');
  expect(view.read().connections[0]?.picked).toEqual(['old/free']);
  fireEvent.click(screen.getByRole('checkbox', { name: 'zero token cost' }));
  expect(screen.getByText('live/free')).toBeTruthy();
  expect(screen.queryByText('old/free')).toBeNull();
  expect(screen.queryByText('live/paid')).toBeNull();
  expect(screen.queryByText('live/unknown')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'live/free' }));
  expect(view.read().connections[0]?.picked).toEqual(['old/free', 'live/free']);

  vi.mocked(listModels).mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  expect(await screen.findByText('Refresh the list to verify zero token prices.')).toBeTruthy();
  expect(view.read().connections[0]?.models.length).toBe(3);
  expect(view.read().connections[0]?.fetchedAt).toBeNull();
  expect(view.read().active?.model).toBe('old/free');
});

it('does not auto-fetch disabled or unconfigured private catalogues, and merges concurrent public results', async () => {
  const router = newConnection('openrouter', []);
  const kilo = newConnection('kilo', [router]);
  const off = { ...newConnection('requesty', [router, kilo]), disabled: true };
  const groq = newConnection('groq', [router, kilo, off]);
  vi.mocked(listModels).mockImplementation(async (provider) => [{ id: provider + '/actual' }]);
  const view = mount({ connections: [router, kilo, off, groq], active: null });
  // Closed ones load too.
  await waitFor(() => expect(view.read().connections.map(c => c.models[0]?.id)).toEqual(['openrouter/actual', 'kilo/actual', undefined, undefined]));
  expect(listModels).toHaveBeenCalledTimes(2);
  // Supplying a key to this selected fixed preset begins the private listing.
  await act(async () => setApiKey(groq.id, 'dummy-key'));
  await waitFor(() => expect(view.read().connections[3]?.models[0]?.id).toBe('groq/actual'));
  expect(listModels).toHaveBeenCalledTimes(3);
});

it('rejects late private catalogue responses after key rotation or disabling', async () => {
  const groq = newConnection('groq', []);
  setApiKey(groq.id, 'old-dummy');
  let finishOld!: (models: ModelInfo[]) => void;
  let finishNew!: (models: ModelInfo[]) => void;
  vi.mocked(listModels).mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve; }));
  const view = mount({ connections: [groq], active: null });
  await waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
  await act(async () => setApiKey(groq.id, 'new-dummy'));
  await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
  await act(async () => finishOld([{ id: 'old-key-only' }]));
  expect(view.read().connections[0]?.models).toEqual([]);
  fireEvent.click(screen.getByRole('switch', { name: 'Use Groq' }));
  await act(async () => finishNew([{ id: 'disabled-key-only' }]));
  expect(view.read().connections[0]?.models).toEqual([]);
  expect(listModels).toHaveBeenCalledTimes(2);
});

it('refreshes an authenticated catalogue on remount after a key change outside Settings', async () => {
  const groq = { ...newConnection('groq', []), models: [{ id: 'old-key-model' }], fetchedAt: Date.now() };
  setApiKey(groq.id, 'old-key');
  vi.mocked(listModels).mockResolvedValueOnce([{ id: 'old-key-model' }]);
  const view = mount({ connections: [groq], active: null });
  await waitFor(() => expect(view.read().connections[0]?.fetchedAt).not.toBeNull());
  view.unmount();
  setApiKey(groq.id, 'new-key');
  vi.mocked(listModels).mockResolvedValueOnce([{ id: 'new-key-model' }]);
  mount(view.read());
  expect(await screen.findByText('new-key-model')).toBeTruthy();
  expect(screen.queryByText('old-key-model')).toBeNull();
});

it('keeps visited endpoint picks but invalidates their old key catalogue and test', async () => {
  const start = initial();
  setApiKey('custom', 'old-key');
  const view = mount(start);
  editServer(newUrl);
  await act(async () => setApiKey('custom', 'new-key'));
  editServer(oldUrl);
  expect(view.read().connections[0]).toMatchObject({ picked: ['llama3.2', 'old-model'], models: start.connections[0]?.models, fetchedAt: null, test: null });
});

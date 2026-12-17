// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildFullBackup } from '../../src/client/backup';

/** jsdom has no IndexedDB; tests/client checks the order and choice, keyVault itself runs in a real browser. */
const saved = new Map<string, string>();
let refuse = false;
vi.mock('../../src/client/ai/keyVault', () => ({
  canRemember: () => true,
  rememberedKeys: async () => new Map(saved),
  rememberKey: async (id: string, value: string) => {
    if (refuse) throw new Error('storage blocked');
    saved.set(id, value);
  },
  dropKey: async (id: string) => void saved.delete(id),
  dropAllKeys: async () => saved.clear()
}));

/** A fresh copy of the store, as after a reload. */
async function reload() {
  vi.resetModules();
  const store = await import('../../src/client/ai/keyStore');
  return store;
}

beforeEach(() => {
  saved.clear();
  localStorage.clear();
  refuse = false;
});
afterEach(cleanup);

it('remembers a key across a reload only when asked to, and never in a backup', async () => {
  let store = await reload();
  store.setApiKey('openai', ' sk-kept ', true);
  store.setApiKey('anthropic', 'sk-this-tab');
  await vi.waitFor(() => expect(store.isRemembered('openai')).toBe(true));
  expect(store.isRemembered('anthropic')).toBe(false);
  expect(buildFullBackup() + JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('sk-');

  store = await reload();
  await store.loadKeys();
  expect(store.getApiKey('openai')).toBe('sk-kept');
  expect(store.getApiKey('anthropic')).toBe('');
});

it('forgets a remembered key for good', async () => {
  let store = await reload();
  store.setApiKey('openai', 'sk-kept', true);
  store.setApiKey('gemini', 'sk-other', true);
  store.setApiKey('openai', '');
  await vi.waitFor(() => expect([...saved.keys()]).toEqual(['gemini']));
  await store.forgetAllKeys();
  store = await reload();
  await store.loadKeys();
  expect(store.getApiKey('openai') + store.getApiKey('gemini')).toBe('');
});

it('does not let a slow load undo a key changed or forgotten meanwhile', async () => {
  saved.set('openai', 'sk-old');
  saved.set('gemini', 'sk-gone');
  const store = await reload();
  const loading = store.loadKeys();
  store.setApiKey('openai', 'sk-new');
  store.setApiKey('gemini', '');
  await loading;
  expect(store.getApiKey('openai')).toBe('sk-new');
  expect(store.getApiKey('gemini')).toBe('');
});

it('says the key is only in this tab when unticked or when the browser refuses', async () => {
  await reload();
  const { KeyForm } = await import('../../src/client/components/AiConnections');
  const { newConnection } = await import('../../src/client/ai/connections');
  const add = () => {
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: 'sk-x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
  };
  render(<KeyForm connection={newConnection('openai', [])} />);
  add();
  expect(await screen.findByText('Key saved on this device')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Forget key' }));
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  expect(document.activeElement).toBe(cancel);
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByText('Key saved on this device')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Forget key' }));
  fireEvent.click(screen.getByRole('button', { name: 'Forget API key' }));
  expect(document.activeElement).toBe(screen.getByLabelText('OpenAI API key'));

  refuse = true;
  add();
  expect(screen.getByText('Key added for this tab')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Forget key' }));
  fireEvent.click(screen.getByRole('button', { name: 'Forget API key' }));

  refuse = false;
  fireEvent.click(screen.getByRole('checkbox', { name: 'Remember on this device' }));
  add();
  expect(screen.getByText('Key added for this tab')).toBeTruthy();
  await vi.waitFor(() => expect(saved.size).toBe(0));
});

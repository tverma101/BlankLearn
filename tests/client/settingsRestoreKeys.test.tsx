// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The restore flow must not dead-end if forgetting the keys fails: the
// learner still gets the outcome (restored, or refused with its message).
// Mock only forgetAllKeys so one test can make it reject; everything else
// in the module stays real.
vi.mock('../../src/client/ai/keyStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/ai/keyStore')>();
  return { ...actual, forgetAllKeys: vi.fn(actual.forgetAllKeys) };
});

vi.mock('../../src/client/ai/chatImages', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/ai/chatImages')>();
  return { ...actual, clearAllChatImages: vi.fn(actual.clearAllChatImages) };
});

import { clearAllChatImages } from '../../src/client/ai/chatImages';
import App from '../../src/client/App';
import { loadConversations } from '../../src/client/ai/conversations';
import { forgetAllKeys, getApiKey, setApiKey } from '../../src/client/ai/keyStore';

const KEY = '[REDACTED]';
const forgetMock = vi.mocked(forgetAllKeys);
let realForget: typeof forgetAllKeys;

const backupText = JSON.stringify({
  format: 'blanklearn-backup-v1',
  exportedAt: '2026-01-01T00:00:00.000Z',
  entries: {
    'blanklearn:notes:v1': JSON.stringify([{ id: 'noteaa1234', title: 'Restored', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null }])
  }
});

async function pickBackupAndFindReplace(timeout = 1000) {
  history.replaceState(null, '', '/#/settings/data');
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Download backup' }, { timeout })).toBeTruthy();
  const file = new File([backupText], 'backup.json', { type: 'application/json' });
  fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
  return screen.findByRole('button', { name: 'Replace my data' });
}

beforeEach(async () => {
  if (!realForget) {
    realForget = (await vi.importActual<typeof import('../../src/client/ai/keyStore')>('src/client/ai/keyStore')).forgetAllKeys;
  }
  forgetMock.mockReset();
  forgetMock.mockImplementation(realForget);
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, text: async () => '{"status":"ok"}', json: async () => ({ status: 'ok' }) }) as Response)
  );
  await realForget();
  setApiKey('openai', KEY);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('restore when forgetting keys fails', () => {
  it('still shows the refusal message when forgetAllKeys rejects and the restore is refused', async () => {
    const replace = await pickBackupAndFindReplace();
    const failing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    // The real call drops the in-memory keys first; only the vault step fails.
    forgetMock.mockImplementationOnce(async () => {
      await realForget();
      throw new Error('vault refused');
    });
    try {
      fireEvent.click(replace);
      expect(await screen.findByText(/saved AI keys were forgotten; re-enter them in Settings → AI connections/)).toBeTruthy();
      expect(screen.getByText(/Your work is unchanged/)).toBeTruthy();
    } finally {
      failing.mockRestore();
    }
    // The in-memory keys were still dropped before the vault work failed.
    expect(getApiKey('openai')).toBe('');
  });

  it('still restores when forgetAllKeys rejects and the restore succeeds', async () => {
    const replace = await pickBackupAndFindReplace();
    // The real call drops the in-memory keys first; only the vault step fails.
    forgetMock.mockImplementationOnce(async () => {
      await realForget();
      throw new Error('vault refused');
    });
    fireEvent.click(replace);
    await waitFor(() => expect(localStorage.getItem('blanklearn:notes:v1')).toContain('Restored'));
    expect(screen.queryByText(/keys were forgotten/)).toBeNull();
  });
});

describe('backup selection ordering', () => {
  it('does not replace the selected backup with an older file whose read finishes last', async () => {
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    await screen.findByRole('button', { name: 'Download backup' });
    const input = screen.getByLabelText('Backup file');
    let finishFirst!: (text: string) => void;
    const first = new File([], 'old.json');
    vi.spyOn(first, 'text').mockImplementation(() => new Promise((resolve) => { finishFirst = resolve; }));
    const newer = JSON.parse(backupText);
    const rows = JSON.parse(newer.entries['blanklearn:notes:v1']);
    rows.push({ ...rows[0], id: 'notebb1234', title: 'Second' });
    newer.entries['blanklearn:notes:v1'] = JSON.stringify(rows);
    fireEvent.change(input, { target: { files: [first] } });
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(newer)], 'new.json')] } });
    expect(await screen.findByText(/2 notes/)).toBeTruthy();
    await act(async () => finishFirst(backupText));
    expect(screen.queryByText(/2 notes/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace my data' }));
    await waitFor(() => expect(localStorage.getItem('blanklearn:notes:v1')).toContain('Second'));
  });

  it('removes an old replacement confirmation as soon as a different backup is selected', async () => {
    await pickBackupAndFindReplace();
    const input = screen.getByLabelText('Backup file');
    let finish!: (text: string) => void;
    const next = new File([], 'invalid.json');
    vi.spyOn(next, 'text').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(input, { target: { files: [next] } });
    expect(screen.queryByRole('button', { name: 'Replace my data' })).toBeNull();
    await act(async () => finish('invalid'));
    expect(await screen.findByText(/invalid.json isn't a BlankLearn backup/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Replace my data' })).toBeNull();
  });
});

describe('destructive data operation ordering', () => {
  it('does not let a delayed restore overwrite a later delete confirmation', async () => {
    const replace = await pickBackupAndFindReplace(10000);
    let finish!: () => void;
    forgetMock.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    fireEvent.click(replace);
    const deleteButton = screen.getByRole('button', { name: 'Delete everything' }) as HTMLButtonElement;
    // An enabled button would let the learner confirm deletion while the
    // already-confirmed restore is still waiting on its vault operation.
    if (!deleteButton.disabled) {
      fireEvent.click(deleteButton);
      const dialog = screen.getByRole('alertdialog', { name: 'Delete everything' });
      fireEvent.click(dialog.querySelector('button')!);
      expect(localStorage.getItem('blanklearn:notes:v1')).toBeNull();
    }
    const blockedDelete = deleteButton.disabled;
    const blockedRestore = (screen.getByRole('button', { name: 'Restore backup' }) as HTMLButtonElement).disabled;
    // Reopening Settings must not give a fresh confirmation while the first
    // operation is outstanding (the navigation unmounts its component).
    cleanup();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    const reopenedDelete = await screen.findByRole('button', { name: 'Delete everything' }, { timeout: 10000 }) as HTMLButtonElement;
    const blockedAfterReopen = reopenedDelete.disabled;
    await act(async () => finish());
    await waitFor(() => expect(localStorage.getItem('blanklearn:notes:v1')).toContain('Restored'));
    expect(blockedDelete).toBe(true);
    expect(blockedRestore).toBe(true);
    expect(blockedAfterReopen).toBe(true);
    await waitFor(() => expect(reopenedDelete.disabled).toBe(false));
  });
});

describe('partial chat backup damage', () => {
  it('warns before restoring a chat that loses an unreadable message', async () => {
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    await screen.findByRole('button', { name: 'Download backup' }, { timeout: 10000 });
    const backup = JSON.parse(backupText);
    const good = { id: 'chatgood', title: 'Cells', createdAt: 1, updatedAt: 2,
      messages: [{ role: 'user', content: 'keep this', at: 1 }, { role: 'assistant', at: 2 }] };
    backup.entries['blanklearn:chat:v2'] = JSON.stringify([good]);
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [new File([JSON.stringify(backup)], 'chat.json')] } });
    const replace = await screen.findByRole('button', { name: 'Replace my data' }) as HTMLButtonElement;
    expect(screen.queryByText(/Some items in this backup can’t be read.*chat history/)).toBeTruthy();
    expect(replace.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'I understand — restore the rest anyway' }));
    expect(replace.disabled).toBe(false);
    fireEvent.click(replace);
    await waitFor(() => expect(loadConversations().find((chat) => chat.id === good.id)?.messages.map((m) => m.content)).toEqual(['keep this']));
  });
});

describe('delete everything media cleanup', () => {
  it('keeps deletion pending until chat attachment cleanup completes', async () => {
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    const deleteButton = await screen.findByRole('button', { name: 'Delete everything' }, { timeout: 10000 }) as HTMLButtonElement;
    let finish!: () => void;
    vi.mocked(clearAllChatImages).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    fireEvent.click(deleteButton);
    const dialog = screen.getByRole('alertdialog', { name: 'Delete everything' });
    fireEvent.click(dialog.querySelector('button')!);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    try {
      // Let the other deletion steps settle; the page must not reload
      // or unlock destructive controls while the attachment DB is clearing.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(screen.getByText('Finishing the data change…')).toBeTruthy();
      expect(deleteButton.disabled).toBe(true);
    } finally {
      await act(async () => finish());
    }
    await waitFor(() => expect(deleteButton.disabled).toBe(false));
  });
});

describe('Create history backup preview', () => {
  it('identifies a backup containing only saved Create work as restorable', async () => {
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    await screen.findByRole('button', { name: 'Download backup' }, { timeout: 10000 });
    const creation = { id: 'creation1', title: 'Cells', createdAt: 1, updatedAt: 2,
      state: { topic: 'Cells', turns: [{ role: 'user', content: 'Make notes about cells' }] } };
    const backup = { format: 'blanklearn-backup-v1', entries: {
      'blanklearn:create:v2': JSON.stringify([creation])
    } };
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [new File([JSON.stringify(backup)], 'create.json')] } });
    const replace = await screen.findByRole('button', { name: 'Replace my data' }) as HTMLButtonElement;
    expect(screen.queryByText(/1 creation/)).toBeTruthy();
    expect(screen.queryByText(/Restoring it leaves nothing saved here/)).toBeNull();
    expect(replace.disabled).toBe(false);
    fireEvent.click(replace);
    await waitFor(() => expect(localStorage.getItem('blanklearn:create:v2')).toContain('Make notes about cells'));
  });
});

it('acknowledges partly unreadable saved creation history', async () => {
  history.replaceState(null, '', '/#/settings/data');
  render(<App />);
  await screen.findByRole('button', { name: 'Download backup' }, { timeout: 10000 });
  const creation = { id: 'creation1', title: 'Cells', createdAt: 1, updatedAt: 2, state: { topic: 'Cells' } };
  const backup = { format: 'blanklearn-backup-v1', entries: { 'blanklearn:create:v2': JSON.stringify([creation, null]) } };
  fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [new File([JSON.stringify(backup)], 'mixed-create.json')] } });
  const replace = await screen.findByRole('button', { name: 'Replace my data' }) as HTMLButtonElement;
  expect(screen.queryByText(/1 creation/)).toBeTruthy();
  expect(replace.disabled).toBe(true);
  expect(screen.queryByText(/Some items in this backup can’t be read.*saved Create work/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'I understand — restore the rest anyway' }));
  expect(replace.disabled).toBe(false);
  fireEvent.click(replace);
  await waitFor(() => expect(localStorage.getItem('blanklearn:create:v2')).toContain('creation1'));
});

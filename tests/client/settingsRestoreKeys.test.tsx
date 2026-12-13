// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The restore flow must not dead-end if forgetting the keys fails: the
// learner still gets the outcome (restored, or refused with its message).
// Mock only forgetAllKeys so one test can make it reject; everything else
// in the module stays real.
vi.mock('../../src/client/ai/keyStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/ai/keyStore')>();
  return { ...actual, forgetAllKeys: vi.fn(actual.forgetAllKeys) };
});

import App from '../../src/client/App';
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

async function pickBackupAndFindReplace() {
  history.replaceState(null, '', '/#/settings/data');
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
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

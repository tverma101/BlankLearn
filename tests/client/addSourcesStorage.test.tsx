// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { clientStorage, flushClientStorage, initClientStorage } from '../../src/client/clientStorage';
import AddSources from '../../src/client/components/AddSources';
import { NOTES_KEY, noteStore } from '../../src/client/notes';
import { RECENT_KEY } from '../../src/client/recent';
import { retryUnsaved, unsavedValue } from '../../src/client/saveHealth';

afterEach(cleanup);

async function storedEntry(key: string): Promise<{ value: string } | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('blanklearn-library');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('entries', 'readonly');
      const request = tx.objectStore('entries').get(key);
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

it('keeps partially persisted sources recoverable without reporting success or offering a duplicate Add', async () => {
  await initClientStorage();
  const nativePut = IDBObjectStore.prototype.put;
  const failed = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: {key?: string}, key?: IDBValidKey) {
    if (value.key === NOTES_KEY) throw new DOMException('IndexedDB is full', 'QuotaExceededError');
    return nativePut.call(this, value, key);
  });
  const onSaveCards = vi.fn(async () => {
    clientStorage.setItem(RECENT_KEY, JSON.stringify([{ id: 'set00001', title: 'Terms', sourceMarkdown: '# Terms' }]));
    return { id: 'set00001', created: true };
  });
  const onClose = vi.fn();
  const onStudy = vi.fn();
  const onDeleteSets = vi.fn();
  const toast = vi.fn();
  try {
    render(<AddSources folderId={null} onSaveCards={onSaveCards} onDeleteSets={onDeleteSets} onStudy={onStudy}
      onAdded={vi.fn()} onClose={onClose} showToast={toast} />);
    fireEvent.change(screen.getByLabelText('Source files'), { target: { files: [
      new File(['Notes about ATP.'], 'Notes.md'),
      new File(['Osmosis,water moving'], 'Terms.csv')
    ] } });
    const save = screen.getByRole('button', { name: 'Add and study' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await flushClientStorage();
    await waitFor(() => expect(unsavedValue(NOTES_KEY)).toContain('Notes about ATP.'));
    await waitFor(() => expect(screen.queryByRole('alert') || toast.mock.calls.length).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toMatch(/Couldn.t confirm that all sources were saved/);
    expect(onClose).not.toHaveBeenCalled();
    expect(onStudy).not.toHaveBeenCalled();
    expect(onDeleteSets).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(save.disabled).toBe(true);
    expect((await storedEntry(RECENT_KEY))?.value).toContain('set00001');
    expect(await storedEntry(NOTES_KEY)).toBeUndefined();
    expect(noteStore.all()).toHaveLength(1);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    failed.mockRestore();
  }
  expect(retryUnsaved()).toBe(true);
  await flushClientStorage();
  expect(unsavedValue(NOTES_KEY)).toBeNull();
  expect((await storedEntry(NOTES_KEY))?.value).toContain('Notes about ATP.');
  expect(noteStore.all()).toHaveLength(1);
  expect(onSaveCards).toHaveBeenCalledOnce();
});

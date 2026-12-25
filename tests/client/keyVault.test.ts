// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { dropAllKeys, rememberKey, rememberedKeys } from '../../src/client/ai/keyVault';

/** Write a raw value into the vault store, as a damaged or foreign entry would be. */
function putRaw(id: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('blanklearn-keys', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('vault');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('vault', 'readwrite');
      tx.objectStore('vault').put(value, id);
      tx.oncomplete = () => {
        open.result.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

afterEach(async () => {
  await dropAllKeys().catch(() => undefined);
});

describe('key vault', () => {
  it('keeps every readable key when one entry is malformed', async () => {
    await rememberKey('first', 'test-value-one');
    await rememberKey('second', 'test-value-two');
    await putRaw('key:broken', null);
    const keys = await rememberedKeys();
    expect(keys.get('first')).toBe('test-value-one');
    expect(keys.get('second')).toBe('test-value-two');
    // There, but unreadable: account sync must not take it for forgotten.
    expect(keys.get('broken')).toBe('');
  });
});

// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { clientStorage, flushClientStorage, initClientStorage } from '../../src/client/clientStorage';

const keys = () => Array.from({ length: clientStorage.length }, (_, index) => clientStorage.key(index));

describe('clientStorage.key order', () => {
  it('lists cached keys in insertion order and refreshes after writes, updates and clears', async () => {
    await initClientStorage();
    clientStorage.clear();
    await flushClientStorage();

    clientStorage.setItem('blanklearn:a', '1');
    clientStorage.setItem('blanklearn:b', '2');
    clientStorage.setItem('blanklearn:c', '3');
    expect(keys()).toEqual(['blanklearn:a', 'blanklearn:b', 'blanklearn:c']);
    expect(clientStorage.key(3)).toBeNull();

    // Reading the list must not freeze it when keys are added, updated or removed.
    clientStorage.setItem('blanklearn:d', '4');
    expect(keys()).toEqual(['blanklearn:a', 'blanklearn:b', 'blanklearn:c', 'blanklearn:d']);
    clientStorage.setItem('blanklearn:b', 'updated');
    expect(keys()).toEqual(['blanklearn:a', 'blanklearn:b', 'blanklearn:c', 'blanklearn:d']);
    clientStorage.removeItem('blanklearn:b');
    expect(keys()).toEqual(['blanklearn:a', 'blanklearn:c', 'blanklearn:d']);

    clientStorage.clear();
    expect(clientStorage.length).toBe(0);
    expect(clientStorage.key(0)).toBeNull();
    await flushClientStorage();
  });
});

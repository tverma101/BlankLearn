// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProgress, loadProgress, saveProgress, updateStoredProgress } from '../../src/client/studyStore';
import { clientStorage } from '../../src/client/clientStorage';

/**
 * loadProgress keeps each set's parsed progress, because the rail re-reads
 * every set on each render. These pin when it must read storage again.
 */
const SET = 'set0000001';
const KEY = `blanklearn:set:v1:${SET}`;

describe('loadProgress cache', () => {
  beforeEach(() => clearProgress(SET));

  it('parses unchanged progress once', () => {
    saveProgress(SET, { ...loadProgress(SET), testBest: 70 });
    expect(loadProgress(SET)).toBe(loadProgress(SET));
  });

  it('returns a save, a change made outside saveProgress, and a clear', () => {
    saveProgress(SET, { ...loadProgress(SET), testBest: 70 });
    const first = loadProgress(SET);
    expect(first.testBest).toBe(70);

    saveProgress(SET, { ...first, testBest: 80 });
    expect(loadProgress(SET).testBest).toBe(80);
    expect(first.testBest).toBe(70);

    // Another tab's save or a restored backup changes the stored text directly.
    clientStorage.setItem(KEY, JSON.stringify({ ...first, testBest: 90 }));
    expect(loadProgress(SET).testBest).toBe(90);

    clearProgress(SET);
    expect(loadProgress(SET).testBest).toBeNull();
  });

  it('skips the storage write when an update leaves progress unchanged', () => {
    saveProgress(SET, { ...loadProgress(SET), testBest: 70 });
    const before = loadProgress(SET);
    const setItem = vi.spyOn(clientStorage, 'setItem');
    try {
      expect(updateStoredProgress(SET, (progress) => progress)).toBe(before);
      expect(setItem).not.toHaveBeenCalled();
      expect(updateStoredProgress(SET, (progress) => ({ ...progress, testBest: 80 })).testBest).toBe(80);
      expect(setItem).toHaveBeenCalledTimes(1);
    } finally {
      setItem.mockRestore();
    }
  });
});

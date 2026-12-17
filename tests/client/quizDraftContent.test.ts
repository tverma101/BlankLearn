// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { quizDraftKey, savedQuizDraftHasContent, type QuizDraft } from '../../src/client/quizDraftContent';
import { clearAllQuizDrafts, keepQuizDraft } from '../../src/client/quizDrafts';

const draft = (prompt: string, epoch = 1): QuizDraft => ({
  base: 'base',
  epoch,
  questions: [{ prompt, choices: ['', ''], answer: 0, why: '', origin: 0 }],
});

describe('savedQuizDraftHasContent', () => {
  beforeEach(() => {
    clearAllQuizDrafts();
    sessionStorage.clear();
  });

  it('distinguishes typed content from the blank starter without clearing the draft', () => {
    sessionStorage.setItem(quizDraftKey('quiz1'), JSON.stringify(draft('', 2)));
    expect(savedQuizDraftHasContent('quiz1', 2)).toBe(false);

    sessionStorage.setItem(quizDraftKey('quiz1'), JSON.stringify(draft('Typed prompt', 2)));
    expect(savedQuizDraftHasContent('quiz1', 2)).toBe(true);
    expect(sessionStorage.getItem(quizDraftKey('quiz1'))).not.toBeNull();
  });

  it('rejects a stale epoch without clearing it', () => {
    sessionStorage.setItem(quizDraftKey('quiz1'), JSON.stringify(draft('Typed prompt', 1)));
    expect(savedQuizDraftHasContent('quiz1', 2)).toBe(false);
    expect(sessionStorage.getItem(quizDraftKey('quiz1'))).not.toBeNull();
  });

  it('sees the in-memory fallback when session storage refuses the write', () => {
    const original = Storage.prototype.setItem;
    const mock = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new DOMException('No space', 'QuotaExceededError');
      return original.call(this, key, value);
    });
    try {
      expect(keepQuizDraft('quiz1', draft('Typed prompt'))).toBe(false);
      expect(savedQuizDraftHasContent('quiz1', 1)).toBe(true);
    } finally {
      mock.mockRestore();
    }
  });
});

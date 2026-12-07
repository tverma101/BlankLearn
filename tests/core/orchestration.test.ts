import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationInput } from '../../src/core/types.js';

const state = vi.hoisted(() => ({
  selectCalls: [] as GenerationInput[],
  resolveCalls: 0,
}));

vi.mock('../../src/core/overrides.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/overrides.js')>();
  return {
    ...actual,
    resolveOverrides: vi.fn((...args: Parameters<typeof actual.resolveOverrides>) => {
      state.resolveCalls += 1;
      return actual.resolveOverrides(...args);
    }),
  };
});

vi.mock('../../src/core/select.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/select.js')>();
  return {
    ...actual,
    selectCandidates: vi.fn((...args: Parameters<typeof actual.selectCandidates>) => {
      const [extraction, , input] = args;
      state.selectCalls.push(input);
      return {
        selected: extraction.candidates.filter((candidate) => candidate.eligible),
        warnings: [],
      };
    }),
  };
});

import { generateClozeInternal } from '../../src/core/generate.js';
import { resolveOverrides } from '../../src/core/overrides.js';
import { selectCandidates } from '../../src/core/select.js';

describe('generation override orchestration', () => {
  beforeEach(() => {
    state.selectCalls = [];
    state.resolveCalls = 0;
    vi.mocked(resolveOverrides).mockClear();
    vi.mocked(selectCandidates).mockClear();
  });

  it('resolves overrides once and strips them before automatic selection', () => {
    // A clause boundary keeps `gamma` a complete nominal term for the
    // include; the content-word run itself is covered by the candidate proof.
    const source = 'alpha beta. gamma is present. delta epsilon.';

    const result = generateClozeInternal({
      sourceMarkdown: source,
      difficulty: 80,
      overrides: { include: [{ text: 'gamma' }] },
    });

    expect(state.resolveCalls).toBe(1);
    expect(vi.mocked(resolveOverrides)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(selectCandidates)).toHaveBeenCalledTimes(1);
    expect(state.selectCalls).toHaveLength(1);
    expect(state.selectCalls[0]?.overrides).toBeUndefined();
    expect(result.blanks.filter((blank) => blank.answer === 'gamma')).toHaveLength(1);
  });
});

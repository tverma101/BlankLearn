import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareStudyMaterial, STUDY_MODES, repairPrompt } from '../../src/client/ai/prepare';

const notes = '# Cells\n\n**Mitochondria** make ATP.\n\n**Ribosome** make proteins.\n\n**Nucleus** holds DNA.\n';
const cards = [
  { term: 'Mitochondria', definition: 'make ATP', id: 'a' },
  { term: 'Ribosome', definition: 'make proteins', id: 'b' },
  { term: 'Nucleus', definition: 'holds DNA', id: 'c' }
];

function stub(routes: Record<string, unknown | ((body: any) => unknown)>) {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      const route = routes[url];
      if (route === undefined) return { ok: false, status: 404, text: async () => '{"code":"NOT_FOUND"}' } as Response;
      const value = typeof route === 'function' ? route(body) : route;
      return { ok: true, status: 200, text: async () => JSON.stringify(value) } as Response;
    })
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('prepare study material', () => {
  it('validates every selected mode through the public study routes and never touches a grade route', async () => {
    const calls = stub({
      '/api/cards': { cards },
      '/api/generate': { blanks: [{ blankId: 'b1' }, { blankId: 'b2' }] },
      '/api/test': { testId: 't1', questions: [{ id: 'q1' }], warnings: [] },
      '/api/learn/round': { questions: [{ id: 'l1' }], counts: [0, 0, 0, 3], done: false }
    });
    const report = await prepareStudyMaterial(notes, STUDY_MODES);
    expect(report.ok).toBe(true);
    expect(report.cards).toHaveLength(3);
    expect(report.modes.map((m) => m.mode)).toEqual([...STUDY_MODES]);
    expect(report.modes.every((m) => m.ok)).toBe(true);
    expect(calls.map((c) => c.url).sort()).toEqual(['/api/cards', '/api/generate', '/api/learn/round', '/api/test']);
    expect(calls.some((c) => c.url.includes('/grade') || c.url.includes('/answer'))).toBe(false);
    expect(JSON.stringify(calls)).not.toContain('expected');
  });

  it('catches zero cards, zero blanks and duplicate terms with an actionable message', async () => {
    stub({ '/api/cards': { cards: [] } });
    const none = await prepareStudyMaterial(notes);
    expect(none.ok).toBe(false);
    expect(none.error).toMatch(/No cards were extracted/);

    stub({ '/api/cards': { cards }, '/api/generate': { blanks: [] } });
    const noBlanks = await prepareStudyMaterial(notes, ['blanks']);
    expect(noBlanks.ok).toBe(false);
    expect(noBlanks.error).toMatch(/No fill-in blanks/);

    stub({ '/api/cards': { cards: [...cards, { ...cards[0], id: 'd', definition: 'other' }] } });
    const repeated = await prepareStudyMaterial(notes, ['flashcards']);
    expect(repeated.ok).toBe(false);
    expect(repeated.error).toMatch(/repeat the term/);
    expect(repairPrompt(repeated.error!)).toContain('full corrected notes only');
  });

  it('treats malformed service output as a failure and lets cancellation abort the check', async () => {
    stub({ '/api/cards': {} });
    const malformed = await prepareStudyMaterial(notes, ['flashcards']);
    expect(malformed.ok).toBe(false);
    expect(malformed.error).toMatch(/could not read/);

    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('Stopped', 'AbortError');
      })
    );
    await expect(prepareStudyMaterial(notes, ['flashcards'], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchHealth, generateCloze, gradeAnswers } from '../../src/client/api';
import { GENERATION_INPUT, makeGenerateResponse, makeGradeResponse } from './fixtures';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('client API', () => {
  it('POSTs the exact generation input to /api/generate and parses the exercise', async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(makeGenerateResponse()));
    vi.stubGlobal('fetch', fetchMock);

    const result = await generateCloze(GENERATION_INPUT);
    expect(result.exerciseId).toBe('exercise-test-1');
    expect(result.blanks).toHaveLength(2);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/generate');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual(GENERATION_INPUT);
  });

  it('POSTs generationInput verbatim plus answers to /api/grade', async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(makeGradeResponse()));
    vi.stubGlobal('fetch', fetchMock);

    const request = {
      generationInput: GENERATION_INPUT,
      exerciseId: 'exercise-test-1',
      answers: [
        { blankId: 'BL000001', value: 'Mitochondria' },
        { blankId: 'BL000002', value: '' }
      ]
    };
    const result = await gradeAnswers(request);
    expect(result.score.ratio).toBe(0.5);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/grade');
    expect(JSON.parse(init?.body as string)).toEqual(request);
  });

  it('maps ProblemDetails errors to a friendly ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            type: 'https://blanklearn.invalid/problems/validation',
            title: 'Validation failed',
            status: 400,
            code: 'VALIDATION_ERROR',
            detail: 'sourceMarkdown is required'
          },
          400
        )
      )
    );
    await expect(generateCloze({ sourceMarkdown: '', difficulty: 10 })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'sourceMarkdown is required'
    });
  });

  it('shows the per-field validation messages instead of the generic summary', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            type: 'https://blanklearn.invalid/problems/validation',
            title: 'Validation failed',
            status: 400,
            code: 'VALIDATION',
            detail: 'Request body failed validation.',
            errors: [{ path: 'sourceMarkdown', message: 'sourceMarkdown must not be empty', code: 'too_small' }]
          },
          400
        )
      )
    );
    await expect(generateCloze({ sourceMarkdown: '', difficulty: 10 })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      code: 'VALIDATION',
      message: expect.stringContaining('must not be empty')
    });
    await expect(generateCloze({ sourceMarkdown: '', difficulty: 10 })).rejects.toThrowError(
      expect.not.stringContaining('Request body failed validation.')
    );
  });

  it('falls back gracefully on non-JSON errors and network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 502 })));
    await expect(fetchHealth()).rejects.toBeInstanceOf(ApiError);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(generateCloze(GENERATION_INPUT)).rejects.toMatchObject({
      message: expect.stringContaining('could not be reached')
    });
  });
});

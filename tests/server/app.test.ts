import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import { analyzeCandidates, generateCloze, gradeAnswers } from '../../src/core/index.js';
import type {
  AnalyzeRequest,
  AnalyzeResponse,
  GenerateResponse,
  GenerationInput,
  GradeRequest,
  GradeResponse
} from '../../src/core/types.js';

// The core engine is implemented by parallel agents. Mock the public
// contract from src/core/index.ts so API behavior is tested deterministically
// and independently of cloze-selection details.
vi.mock('../../src/core/index.js', () => ({
  ALGORITHM_VERSION: 'blanklearn-cloze-v21',
  PLACEHOLDER_PATTERN: /⟦BL(\d{6})⟧/g,
  analyzeCandidates: vi.fn(),
  generateCloze: vi.fn(),
  gradeAnswers: vi.fn(),
  exportAnkiCloze: vi.fn(() => ''),
  normalizeAnswer: vi.fn((value: string) => value.trim().toLowerCase())
}));

const mockAnalyze = vi.mocked(analyzeCandidates);
const mockGenerate = vi.mocked(generateCloze);
const mockGrade = vi.mocked(gradeAnswers);

function validInput(overrides: Partial<GenerationInput> = {}): GenerationInput {
  return {
    sourceMarkdown: 'The powerhouse of the cell is the mitochondria and it makes ATP.',
    difficulty: 50,
    ...overrides
  };
}

function fakeGenerate(input: GenerationInput): GenerateResponse {
  const word = 'mitochondria';
  const start = input.sourceMarkdown.indexOf(word);
  const range =
    start >= 0
      ? { start, end: start + word.length }
      : { start: 0, end: Math.min(4, input.sourceMarkdown.length) };
  const clozeMarkdown =
    start >= 0
      ? `${input.sourceMarkdown.slice(0, start)}⟦BL000001⟧${input.sourceMarkdown.slice(start + word.length)}`
      : input.sourceMarkdown;
  return {
    exerciseId: 'ex-test-001',
    algorithmVersion: 'blanklearn-cloze-v21',
    difficulty: {
      slider: input.difficulty,
      level: 'focused',
      blanksPer100Words: 10,
      phraseMaxWords: 2,
      includeMathExpressions: false,
      includeNumbers: false,
      hintLevel: 'length',
      minCandidateScore: 0.5
    },
    clozeMarkdown,
    blanks: [
      {
        blankId: 'BL000001',
        candidateId: 'cand-1',
        blockId: 'block-1',
        range,
        displayLength: word.length,
        hint: { length: word.length }
      }
    ],
    warnings: [],
    stats: { wordCount: 12, candidateCount: 3, selectedCount: 1, protectedSpanCount: 0 }
  };
}

function fakeAnalyze(input: AnalyzeRequest): AnalyzeResponse {
  const word = 'mitochondria';
  const start = input.sourceMarkdown.indexOf(word);
  const range =
    start >= 0
      ? { start, end: start + word.length }
      : { start: 0, end: Math.min(4, input.sourceMarkdown.length) };
  const protectedMatch = input.sourceMarkdown.match(/`[^`]+`|\$[^$]+\$/);
  const protectedSpans =
    protectedMatch && protectedMatch.index !== undefined
      ? [
          {
            kind: protectedMatch[0].startsWith('`')
              ? ('inline-code' as const)
              : ('inline-math' as const),
            raw: protectedMatch[0],
            range: {
              start: protectedMatch.index,
              end: protectedMatch.index + protectedMatch[0].length
            },
            blockId: 'block-1'
          }
        ]
      : [];
  return {
    algorithmVersion: 'blanklearn-cloze-v21',
    candidates: [
      {
        candidateId: 'cand-1',
        surface: word,
        normalizedSurface: word,
        kind: 'word',
        range,
        blockId: 'block-1',
        score: 0.9,
        reasons: ['test fixture'],
        eligible: true,
        ineligibleReasons: [],
        occurrence: 1
      }
    ],
    protectedSpans,
    warnings: [],
    stats: {
      wordCount: 12,
      candidateCount: 1,
      eligibleCandidateCount: 1,
      protectedSpanCount: protectedSpans.length
    }
  };
}

function fakeGrade(request: GradeRequest): GradeResponse {
  const answer = request.answers[0];
  return {
    exerciseId: 'ex-test-001',
    score: { correct: 1, incorrect: 0, unanswered: 0, total: 1, ratio: 1 },
    results: [
      {
        blankId: answer?.blankId ?? 'BL000001',
        status: 'correct',
        submitted: answer?.value ?? null,
        normalizedSubmitted: answer ? answer.value.trim().toLowerCase() : null,
        expected: 'mitochondria',
        normalizedExpected: 'mitochondria',
        matchedAlias: null
      }
    ],
    warnings: []
  };
}

function codedError(code: string, message: string): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockAnalyze.mockImplementation(fakeAnalyze);
  mockGenerate.mockImplementation(fakeGenerate);
  mockGrade.mockImplementation(fakeGrade);
});

describe('problemFromUnknown stack-overflow masking', () => {
  it('never reports a call-stack overflow as payload-too-large', async () => {
    const { problemFromUnknown } = await import('../../src/server/errors.js');
    const problem = problemFromUnknown(new RangeError('Maximum call stack size exceeded'));
    expect(problem.code).toBe('INTERNAL_ERROR');
    expect(problem.status).toBe(500);
    expect(problem.detail).not.toContain('call stack');
    // A genuine size error still maps to 413.
    expect(problemFromUnknown(new Error('Request payload too large')).code).toBe('PAYLOAD_TOO_LARGE');
    // A domain RangeError without a stack message is not masked by wording.
    expect(problemFromUnknown(new RangeError('dailyCapacity must be a positive number.')).code).not.toBe(
      'PAYLOAD_TOO_LARGE'
    );
  });
});

describe('GET /api/health', () => {
  it('returns ok with the algorithm version', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      algorithmVersion: 'blanklearn-cloze-v21'
    });
  });
});

describe('POST /api/generate', () => {
  it('returns the public exercise contract without answer text', async () => {
    const input = validInput();
    const response = await app.inject({ method: 'POST', url: '/api/generate', payload: input });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.exerciseId).toBe('ex-test-001');
    expect(body.clozeMarkdown).toContain('⟦BL000001⟧');
    expect(body.blanks).toHaveLength(1);
    expect(body.blanks[0]).toMatchObject({ blankId: 'BL000001', candidateId: 'cand-1' });
    // The blanked word must not appear anywhere in the public payload.
    expect(JSON.stringify(body)).not.toContain('mitochondria');
    expect(mockGenerate).toHaveBeenCalledWith(input);
  });

  it('strips answer-like fields even if the core leaks them', async () => {
    const input = validInput();
    mockGenerate.mockImplementation((generationInput: GenerationInput) => {
      const base = fakeGenerate(generationInput);
      return {
        ...base,
        blanks: [
          {
            ...base.blanks[0],
            answer: 'mitochondria',
            acceptedAnswers: ['mitochondria']
          }
        ]
      } as unknown as GenerateResponse;
    });

    const response = await app.inject({ method: 'POST', url: '/api/generate', payload: input });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.blanks[0]).not.toHaveProperty('answer');
    expect(body.blanks[0]).not.toHaveProperty('acceptedAnswers');
    expect(JSON.stringify(body)).not.toContain('mitochondria');
  });

  it('rejects invalid difficulty and source values', async () => {
    const invalidBodies: unknown[] = [
      validInput({ difficulty: 101 }),
      validInput({ difficulty: -1 }),
      validInput({ difficulty: 33.5 }),
      validInput({ difficulty: '50' as unknown as number }),
      { difficulty: 50 },
      validInput({ sourceMarkdown: '' }),
      validInput({ sourceMarkdown: 42 as unknown as string })
    ];

    for (const body of invalidBodies) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: body as Record<string, unknown>
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const problem = response.json();
      expect(problem).toMatchObject({ status: 400, code: 'VALIDATION', title: expect.any(String) });
      expect(Array.isArray(problem.errors)).toBe(true);
      expect(problem.errors.length).toBeGreaterThan(0);
    }
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('rejects cloze shuffle and seed options instead of silently ignoring them', async () => {
    const input = validInput();
    const payload = {
      ...input,
      options: { shuffle: true, seed: 'legacy-seed' }
    };

    for (const url of ['/api/generate', '/api/analyze']) {
      const response = await app.inject({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const problem = response.json() as {
        code: string;
        errors?: { path: string; message: string }[];
      };
      expect(problem.code).toBe('VALIDATION');
      expect(problem.errors?.map((issue) => issue.path)).toContain('options');
      const messages = problem.errors?.map((issue) => issue.message).join(' ') ?? '';
      expect(messages).toMatch(/shuffle/);
      expect(messages).toMatch(/seed/);
    }
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(mockAnalyze).not.toHaveBeenCalled();

    // `locale` is a separate legacy compatibility field; it is still ignored.
    const withLocale = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { ...input, locale: 'en-US' }
    });
    expect(withLocale.statusCode).toBe(200);
    const forwarded = mockGenerate.mock.calls[0]?.[0] as
      | (GenerationInput & Record<string, unknown>)
      | undefined;
    expect(forwarded).not.toHaveProperty('locale');
  });

  it('rejects client-supplied answer keys instead of trusting them', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { ...validInput(), answerKey: { BL000001: 'mitochondria' } }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION' });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('rejects a source larger than 100 KiB with 413', async () => {
    const input = validInput({ sourceMarkdown: 'a'.repeat(100 * 1024 + 1) });
    const response = await app.inject({ method: 'POST', url: '/api/generate', payload: input });

    expect(response.statusCode).toBe(413);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('accepts a source exactly at the 100 KiB limit', async () => {
    const input = validInput({ sourceMarkdown: 'word '.repeat(20_480) });
    expect(input.sourceMarkdown).toHaveLength(100 * 1024);

    const response = await app.inject({ method: 'POST', url: '/api/generate', payload: input });

    expect(response.statusCode).toBe(200);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('rejects non-JSON content types with 415', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify(validInput())
    });

    expect(response.statusCode).toBe(415);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON with a validation problem', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      headers: { 'content-type': 'application/json' },
      payload: '{"sourceMarkdown":'
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION' });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('maps an empty selection to NO_ELIGIBLE_CANDIDATES', async () => {
    mockGenerate.mockImplementation((generationInput: GenerationInput) => ({
      ...fakeGenerate(generationInput),
      blanks: [],
      stats: { wordCount: 1, candidateCount: 0, selectedCount: 0, protectedSpanCount: 0 }
    }));

    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: validInput()
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' });
  });

  it('rejects the same selector in include and exclude overrides', async () => {
    mockGenerate.mockImplementation(() => {
      throw codedError(
        'OVERRIDE_CONFLICT',
        'The same candidate is both included and excluded by manual overrides.'
      );
    });
    const input = validInput({
      overrides: {
        include: [{ candidateId: 'cand-1' }],
        exclude: [{ candidateId: 'cand-1' }]
      }
    });
    const response = await app.inject({ method: 'POST', url: '/api/generate', payload: input });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ status: 409, code: 'OVERRIDE_CONFLICT' });
    // The engine owns override safety; the server only maps its refusal.
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed override selector shapes', async () => {
    const invalidOverrides: unknown[] = [
      { include: [{ candidateId: 'cand-1', text: 'mitochondria' }] },
      { include: [{ range: { start: 10, end: 10 } }] },
      { include: [{ range: { start: 0, end: 5, extra: true } }] },
      { exclude: [{ acceptedAnswers: ['mitochondria'] }] },
      { include: [{ text: 'mitochondria', occurrence: -1 }] },
      { include: [{ text: 'mitochondria', occurrence: 0.5 }] }
    ];

    for (const overrides of invalidOverrides) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: validInput({ overrides: overrides as GenerationInput['overrides'] })
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'VALIDATION' });
    }
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('forwards override selectors to the engine unchanged', async () => {
    const byId = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: validInput({
        overrides: { include: [{ candidateId: 'cand-1', acceptedAnswers: ['powerhouse'] }] }
      })
    });
    expect(byId.statusCode).toBe(200);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockGenerate.mock.calls[0]?.[0].overrides).toEqual({
      include: [{ candidateId: 'cand-1', acceptedAnswers: ['powerhouse'] }]
    });

    const byText = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: validInput({ overrides: { include: [{ text: 'mitochondria' }] } })
    });
    expect(byText.statusCode).toBe(200);
    expect(mockGenerate).toHaveBeenCalledTimes(2);
  });

  it('delegates non-exact range includes to the core explicit-candidate path', async () => {
    const source = validInput().sourceMarkdown;
    const start = source.indexOf('powerhouse');
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: validInput({
        overrides: {
          include: [{ range: { start, end: start + 'powerhouse'.length } }]
        }
      })
    });

    expect(response.statusCode).toBe(200);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('maps every core override refusal to its documented status', async () => {
    const cases: Array<[string, number]> = [
      ['OVERRIDE_NOT_FOUND', 422],
      ['PROTECTED_OVERRIDE', 422],
      ['OVERRIDE_FRAGMENT', 422],
      ['OVERRIDE_CONFLICT', 409]
    ];

    for (const [code, status] of cases) {
      mockGenerate.mockImplementationOnce(() => {
        throw codedError(code, `Engine refused the override (${code}).`);
      });
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: validInput({ overrides: { include: [{ text: 'mitochondria' }] } })
      });

      expect(response.statusCode, code).toBe(status);
      expect(response.json(), code).toMatchObject({ code });
    }
  });

  it('maps coded core errors to problem codes', async () => {
    mockGenerate.mockImplementation(() => {
      throw codedError('OVERRIDE_NOT_FOUND', 'Override selector not found: cand-x');
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: validInput()
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'OVERRIDE_NOT_FOUND' });
  });
});

describe('POST /api/analyze', () => {
  it('returns candidates and protected spans without requiring difficulty', async () => {
    const payload = { sourceMarkdown: 'The mitochondria makes $x^2$ of energy.' };
    const response = await app.inject({ method: 'POST', url: '/api/analyze', payload });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]).toMatchObject({ candidateId: 'cand-1', eligible: true });
    expect(body.protectedSpans).toHaveLength(1);
    expect(body.stats.eligibleCandidateCount).toBe(1);
    expect(mockAnalyze).toHaveBeenCalledWith(payload);
  });

  it('validates override selectors against the analyzed candidates', async () => {
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: {
        sourceMarkdown: 'The mitochondria makes energy.',
        overrides: { include: [{ candidateId: 'cand-x' }] }
      }
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toMatchObject({ code: 'OVERRIDE_NOT_FOUND' });

    const known = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: {
        sourceMarkdown: 'The mitochondria makes energy.',
        overrides: { include: [{ candidateId: 'cand-1' }] }
      }
    });
    expect(known.statusCode).toBe(200);
  });

  it('still validates difficulty when supplied', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { sourceMarkdown: 'Some source text.', difficulty: 999 }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION' });
    expect(mockAnalyze).not.toHaveBeenCalled();
  });
});

describe('POST /api/grade', () => {
  it('grades answers replayed from the generation input', async () => {
    const payload: GradeRequest = {
      generationInput: validInput(),
      exerciseId: 'ex-test-001',
      answers: [{ blankId: 'BL000001', value: '  Mitochondria  ' }]
    };
    const response = await app.inject({ method: 'POST', url: '/api/grade', payload });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.exerciseId).toBe('ex-test-001');
    expect(body.score).toMatchObject({ correct: 1, total: 1, ratio: 1 });
    expect(body.results[0]).toMatchObject({ blankId: 'BL000001', status: 'correct' });
    expect(mockGrade).toHaveBeenCalledWith(payload);
  });

  it('rejects cloze shuffle and seed in a replayed generation input', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: {
          ...validInput(),
          options: { shuffle: false, seed: null }
        },
        exerciseId: 'ex-test-001',
        answers: [{ blankId: 'BL000001', value: 'mitochondria' }]
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION' });
    expect(mockGrade).not.toHaveBeenCalled();

    // The separate legacy `locale` field keeps its compatibility behaviour.
    const withLocale = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: { ...validInput(), locale: 'en-US' },
        exerciseId: 'ex-test-001',
        answers: [{ blankId: 'BL000001', value: 'mitochondria' }]
      }
    });
    expect(withLocale.statusCode).toBe(200);
    const forwarded = mockGrade.mock.calls[0]?.[0].generationInput as
      | (GenerationInput & Record<string, unknown>)
      | undefined;
    expect(forwarded).not.toHaveProperty('locale');
  });

  it('rejects bad answer payloads', async () => {
    const invalidPayloads: unknown[] = [
      { generationInput: validInput(), answers: { blankId: 'BL000001', value: 'x' } },
      {
        generationInput: validInput(),
        answers: [
          { blankId: 'BL000001', value: 'mitochondria' },
          { blankId: 'BL000001', value: 'again' }
        ]
      },
      { generationInput: validInput(), answers: [{ blankId: 'BL000001' }] },
      { generationInput: validInput(), answers: [{ blankId: 'BL000001', value: 'x', answer: 'mitochondria' }] },
      { answers: [] },
      { generationInput: validInput() }
    ];

    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/grade',
        payload: payload as Record<string, unknown>
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ status: 400, code: 'VALIDATION' });
    }
    expect(mockGrade).not.toHaveBeenCalled();
  });

  it('rejects a mismatched exerciseId', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: validInput(),
        exerciseId: 'ex-someone-elses',
        answers: [{ blankId: 'BL000001', value: 'mitochondria' }]
      }
    });

    expect(response.statusCode).toBe(409);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status: 409, code: 'EXERCISE_MISMATCH' });
  });

  it('maps coded core grading errors to problem codes', async () => {
    mockGrade.mockImplementation(() => {
      throw codedError(
        'EXERCISE_ID_MISMATCH',
        'Submitted answers belong to exercise "ex-other", but the generation input replayed to exercise "ex-test-001".'
      );
    });
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: validInput(),
        exerciseId: 'ex-other',
        answers: [{ blankId: 'BL000001', value: 'mitochondria' }]
      }
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json()).toMatchObject({ code: 'EXERCISE_MISMATCH' });

    mockGrade.mockImplementation(() => {
      throw codedError(
        'UNKNOWN_BLANK_ID',
        'Submitted answer references unknown blank "BL999999" for exercise "ex-test-001".'
      );
    });
    const unknownBlank = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: validInput(),
        exerciseId: 'ex-test-001',
        answers: [{ blankId: 'BL999999', value: 'mitochondria' }]
      }
    });
    expect(unknownBlank.statusCode).toBe(400);
    expect(unknownBlank.json()).toMatchObject({ code: 'VALIDATION' });
  });

  it('enforces the source size limit inside generationInput', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: validInput({ sourceMarkdown: 'a'.repeat(100 * 1024 + 1) }),
        answers: []
      }
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(mockGrade).not.toHaveBeenCalled();
  });
});

describe('framework behavior', () => {
  it('returns problem+json for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/nope' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('answers CORS preflight for the local Vite origin', async () => {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/generate',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type'
      }
    });

    expect([200, 204]).toContain(response.statusCode);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('rate-limits bursts of POST /api/* per IP with RFC 9457 429 and Retry-After', async () => {
    const limited = await buildServer({ rateLimit: { max: 2, windowMs: 60_000 } });
    try {
      const payload = validInput();
      const first = await limited.inject({ method: 'POST', url: '/api/generate', payload, remoteAddress: '198.51.100.10' });
      const second = await limited.inject({ method: 'POST', url: '/api/generate', payload, remoteAddress: '198.51.100.10' });
      const third = await limited.inject({ method: 'POST', url: '/api/generate', payload, remoteAddress: '198.51.100.10' });
      const otherIp = await limited.inject({ method: 'POST', url: '/api/generate', payload, remoteAddress: '198.51.100.11' });
      const health = await limited.inject({ method: 'GET', url: '/api/health', remoteAddress: '198.51.100.10' });

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(third.statusCode).toBe(429);
      expect(third.headers['content-type']).toContain('application/problem+json');
      expect(third.headers['cache-control']).toContain('no-store');
      expect(Number(third.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(third.json()).toMatchObject({ status: 429, code: 'TOO_MANY_REQUESTS' });
      expect(otherIp.statusCode).toBe(200);
      expect(health.statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });
});

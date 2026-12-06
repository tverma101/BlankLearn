import type {
  GenerateResponse,
  GenerationInput,
  GradeRequest,
  GradeResponse,
  ProblemDetails
} from '../core/types';

export class ApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
  }
}

function friendlyMessage(details: ProblemDetails | null): string {
  if (!details) return 'The study service could not be reached. Is `npm run dev` running?';
  if (details.code === 'VALIDATION_ERROR' || details.status === 400) {
    return details.detail ?? details.title ?? 'That feedback could not be turned into blanks. Check the text and try again.';
  }
  if (details.status === 413) return 'That feedback is too large. Try a shorter passage (under 100 KB).';
  if (details.status >= 500) return 'The study service hit a problem generating blanks. Please try again in a moment.';
  return details.detail ?? details.title ?? 'Something went wrong. Please try again.';
}

function parseProblem(body: unknown, status: number): ProblemDetails | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const nested = (record.error && typeof record.error === 'object' ? record.error : record) as Record<
    string,
    unknown
  >;
  const title = typeof nested.title === 'string' ? nested.title : typeof nested.message === 'string' ? nested.message : undefined;
  const detail = typeof nested.detail === 'string' ? nested.detail : undefined;
  const code = typeof nested.code === 'string' ? nested.code : undefined;
  if (!title && !detail && !code) return null;
  return {
    type: typeof nested.type === 'string' ? nested.type : 'about:blank',
    title: title ?? 'Request failed',
    status: typeof nested.status === 'number' ? nested.status : status,
    code: code ?? 'UNKNOWN',
    ...(detail ? { detail } : {})
  };
}

async function requestJson<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(friendlyMessage(null));
  }
  const text = await response.text().catch(() => '');
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const problem = parseProblem(body, response.status);
    throw new ApiError(friendlyMessage(problem), { status: response.status, code: problem?.code });
  }
  if (body === null) throw new ApiError('The study service returned an unexpected response.');
  return body as T;
}

/** Generate a public exercise. The response intentionally contains no answers. */
export function generateCloze(input: GenerationInput, signal?: AbortSignal): Promise<GenerateResponse> {
  return requestJson<GenerateResponse>(
    '/api/generate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    },
    signal
  );
}

/** Grade answers by replaying `generationInput` server-side. */
export function gradeAnswers(request: GradeRequest, signal?: AbortSignal): Promise<GradeResponse> {
  return requestJson<GradeResponse>(
    '/api/grade',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request)
    },
    signal
  );
}

export type HealthResponse = { status: string; algorithmVersion?: string };

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health', { method: 'GET', headers: { Accept: 'application/json' } }, signal);
}

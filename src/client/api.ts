import type { QuizSource } from '../core/quiz-cards';
import type {
  GenerateResponse,
  GenerationInput,
  GradeRequest,
  GradeResponse,
  ProblemDetails
} from '../core/types';
import type { CardEdits, StudyCard } from '../core/facts';
import type { LearnCheck, LearnRound, LearnState, TestAnswer, TestConfig, TestPaper, TestResult } from '../core/study';
import { requestViaOfflineWorker } from './offline/transport';
import type { OfflineReply } from './offline/handler';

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

/** The server's per-field validation messages, when it sent any. */
function validationIssues(details: ProblemDetails): string | undefined {
  const parts: string[] = [];
  for (const issue of details.errors ?? []) {
    if (!issue || typeof issue !== 'object') continue;
    const record = issue as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message : '';
    if (!message) continue;
    const path = typeof record.path === 'string' ? record.path : '';
    parts.push(path && !message.startsWith(path) ? `${path}: ${message}` : message);
    if (parts.length === 3) break;
  }
  return parts.length ? parts.join('; ') : undefined;
}

function friendlyMessage(details: ProblemDetails | null): string {
  if (!details) return 'The study service could not be reached. Check your connection, then try again.';
  if (details.code === 'VALIDATION_ERROR' || details.code === 'VALIDATION' || details.status === 400) {
    // Schema failures carry only a generic summary in `detail`; the
    // actionable per-field messages live in `errors`.
    if (!details.detail || details.detail === 'Request body failed validation.') {
      const issues = validationIssues(details);
      if (issues) return issues;
    }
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
    ...(detail ? { detail } : {}),
    ...(Array.isArray(nested.errors) && nested.errors.length ? { errors: nested.errors } : {})
  };
}

function resultFromBody<T>(body: unknown, status: number): T {
  if (status < 200 || status >= 300) {
    const problem = parseProblem(body, status);
    throw new ApiError(friendlyMessage(problem), { status, code: problem?.code });
  }
  if (body === null || body === undefined) {
    throw new ApiError('The study service returned an unexpected response.');
  }
  return body as T;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * One JSON API call. The network is tried first; only a network-level
 * failure (no connection, dead server) or a known-offline browser switches
 * to the offline worker, which answers with the same contract from
 * src/core. HTTP error responses are real answers and never fall back, so
 * validation and generation problems mean the same online and offline.
 * `/api/health` never falls back on a server deployment: it is the
 * connectivity probe, and the offline worker would always answer "ok".
 * Static hosting builds set VITE_STATIC_ENGINE and use the same worker as
 * the primary engine because no API server exists there.
 */
async function requestJson<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  const staticEngine = import.meta.env.VITE_STATIC_ENGINE === 'true';
  if (staticEngine) {
    // The health probe is the connectivity indicator's only signal, and the
    // worker would always answer "ok": report down while the browser itself
    // says offline, or static builds (Pages, Cloudflare) would show online
    // with no network.
    if (
      path === '/api/health' &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      throw new ApiError(friendlyMessage(null));
    }
    const method = (init.method ?? 'GET').toUpperCase();
    let offlineBody: unknown;
    if (typeof init.body === 'string') {
      try {
        offlineBody = JSON.parse(init.body) as unknown;
      } catch {
        offlineBody = undefined;
      }
    }
    let reply: OfflineReply;
    try {
      reply = await requestViaOfflineWorker(path, method, offlineBody, signal);
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new ApiError('The local study engine could not start in this browser.');
    }
    return resultFromBody<T>(reply.body, reply.status);
  }
  const mayFallBack = path !== '/api/health';
  const knownOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  let networkError: ApiError | null = null;

  if (!mayFallBack || !knownOffline) {
    let response: Response;
    try {
      response = await fetch(path, { ...init, signal });
    } catch (error) {
      if (isAbortError(error)) throw error;
      networkError = new ApiError(friendlyMessage(null));
      if (!mayFallBack) throw networkError;
      response = null as unknown as Response;
    }
    if (networkError === null) {
      const text = await response.text().catch(() => '');
      let body: unknown = null;
      if (text) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = null;
        }
      }
      return resultFromBody<T>(body, response.status);
    }
  }

  // Offline path: the same request, answered by the worker from src/core.
  const method = (init.method ?? 'GET').toUpperCase();
  let offlineBody: unknown;
  if (typeof init.body === 'string') {
    try {
      offlineBody = JSON.parse(init.body) as unknown;
    } catch {
      offlineBody = undefined;
    }
  }
  let reply: OfflineReply;
  try {
    reply = await requestViaOfflineWorker(path, method, offlineBody, signal);
  } catch (error) {
    if (isAbortError(error)) throw error;
    // The worker could not answer either: report the original network
    // failure (or the offline equivalent) exactly as before this fallback.
    throw networkError ?? new ApiError(friendlyMessage(null));
  }
  return resultFromBody<T>(reply.body, reply.status);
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

// ── Study modes ───────────────────────────────────────────────────────────────

function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, signal);
}

/** The notes plus the learner's card edits: everything the server needs to rebuild a set's cards. */
export type StudySource = {
  sourceMarkdown: string;
  edits?: CardEdits;
  /** The learner's own quiz questions the set's cards came from (`quizSources.ts`). */
  quiz?: QuizSource[];
};

/**
 * Cards carry both sides: flashcards need them (SEC-1). `droppedEdits` counts saved card edits that could not be applied.
 * Past the 200-card cap the reply also carries `totalCards` (how many cards the notes produce) and `truncated`.
 */
export function fetchCards(
  source: StudySource,
  signal?: AbortSignal
): Promise<{ cards: StudyCard[]; droppedEdits?: { changed: number; added: number }; totalCards?: number; truncated?: boolean }> {
  return postJson('/api/cards', source, signal);
}

export type TestRequest = StudySource & { config: TestConfig; seed: string; cardIds?: string[] };

/** A practice test paper, without an answer key. */
export function fetchTest(request: TestRequest, signal?: AbortSignal): Promise<TestPaper> {
  return postJson('/api/test', request, signal);
}

export function gradeTest(
  request: TestRequest & { testId: string; answers: Record<string, TestAnswer> },
  signal?: AbortSignal
): Promise<TestResult> {
  return postJson('/api/test/grade', request, signal);
}

export function fetchLearnRound(
  request: StudySource & { mastery: LearnState['mastery']; seed: string },
  signal?: AbortSignal
): Promise<LearnRound> {
  return postJson('/api/learn/round', request, signal);
}

export function checkLearnAnswer(
  request: StudySource & {
    mastery: LearnState['mastery'];
    cardId: string;
    type: 'choice' | 'written';
    response: string;
    override?: boolean;
  },
  signal?: AbortSignal
): Promise<LearnCheck> {
  return postJson('/api/learn/answer', request, signal);
}

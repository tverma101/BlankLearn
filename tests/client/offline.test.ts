import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import workerEntry, { type Env } from '../../src/server/worker.js';
import { cacheControlForPath } from '../../src/server/http-policy.js';
import { handleOfflineApi } from '../../src/client/offline/handler';
import { resetOfflineWorkerForTests } from '../../src/client/offline/transport';
import {
  ApiError,
  checkLearnAnswer,
  fetchCards,
  fetchHealth,
  fetchLearnRound,
  fetchTest,
  generateCloze,
  gradeAnswers,
  gradeTest
} from '../../src/client/api';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { extractCards } from '../../src/core/facts.js';
import type { GenerateResponse, GradeResponse } from '../../src/core/types';
import type { LearnRound, TestPaper } from '../../src/core/study.js';
import { GENERATION_INPUT } from './fixtures';

// The offline worker must answer exactly like the HTTP server: same status,
// same JSON, same answer-exposure rules (SEC-1). These checks run the real
// route table both ways and compare, then drive the page API through a fake
// Worker whose only job is to hand messages to the real offline handler.

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

const cards = extractCards(SAMPLE_MARKDOWN);

async function both(method: 'GET' | 'POST', path: string, body?: unknown) {
  const fastify = await app.inject({ method, url: path, payload: body as object });
  const offline = await handleOfflineApi(method, path, body);
  expect(offline.status, `${method} ${path}`).toBe(fastify.statusCode);
  expect(offline.body, `${method} ${path}`).toEqual(fastify.json());
  return offline.body as never;
}

function allKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => allKeys(item, into));
  else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      into.add(key);
      allKeys(nested, into);
    }
  }
  return into;
}

function allStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(allStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(allStrings);
  return [];
}

const FORBIDDEN_PUBLIC_KEYS = ['answer', 'acceptedAnswers', 'expected', 'key', 'correctAnswer'];

describe('offline handler matches the server contract', () => {
  it('answers health, generate, cards, test, learn and grading like the server', async () => {
    expect(await both('GET', '/api/health')).toMatchObject({ status: 'ok' });

    const exercise = (await both('POST', '/api/generate', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      difficulty: 50
    })) as unknown as GenerateResponse;
    expect(exercise.blanks.length).toBeGreaterThan(0);

    const graded = (await both('POST', '/api/grade', {
      generationInput: { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 },
      exerciseId: exercise.exerciseId,
      answers: exercise.blanks.map((blank) => ({ blankId: blank.blankId, value: '__wrong__' }))
    })) as unknown as GradeResponse;
    expect(graded.results.length).toBe(exercise.blanks.length);
    expect(graded.score.correct).toBe(0);

    const cardReply = (await both('POST', '/api/cards', {
      sourceMarkdown: SAMPLE_MARKDOWN
    })) as { cards: typeof cards };
    expect(cardReply.cards).toEqual(cards);

    const config = { count: 8, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' } as const;
    const paper = (await both('POST', '/api/test', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config,
      seed: 'offline-contract'
    })) as unknown as TestPaper;
    expect(paper.questions.length).toBe(8);

    const testResult = await both('POST', '/api/test/grade', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config,
      seed: 'offline-contract',
      testId: paper.testId,
      answers: {}
    });
    expect(testResult).toMatchObject({ testId: paper.testId, total: 8, correct: 0 });

    const round = (await both('POST', '/api/learn/round', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      seed: 'offline-contract'
    })) as unknown as LearnRound;
    expect(round.questions.length).toBeGreaterThan(0);

    const first = round.questions[0]!;
    const card = cards.find((c) => c.id === first.cardId)!;
    const check = await both('POST', '/api/learn/answer', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      cardId: first.cardId,
      type: first.type,
      response: card.term
    });
    expect(check).toMatchObject({ correct: true, expected: card.term });
  });

  it('reproduces server problems for validation, mismatch and missing data', async () => {
    const validation = await both('POST', '/api/generate', { difficulty: 50 });
    expect(validation).toMatchObject({ code: 'VALIDATION', status: 400 });

    const exercise = (await both('POST', '/api/generate', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      difficulty: 50
    })) as unknown as GenerateResponse;
    const mismatch = await both('POST', '/api/grade', {
      generationInput: { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 },
      exerciseId: 'exercise-does-not-match',
      answers: [{ blankId: exercise.blanks[0]!.blankId, value: 'x' }]
    });
    expect(mismatch).toMatchObject({ code: 'EXERCISE_MISMATCH', status: 409 });

    const noCards = await both('POST', '/api/cards', { sourceMarkdown: 'just words' });
    expect(noCards).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES', status: 422 });

    const unknownCard = await both('POST', '/api/learn/answer', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      cardId: 'card_0000000000000000',
      type: 'written',
      response: 'x'
    });
    expect(unknownCard).toMatchObject({ code: 'NOT_FOUND', status: 404 });

    const unknownRoute = await both('GET', '/api/nope');
    expect(unknownRoute).toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('answers HEAD like the HTTP servers and refuses missing or oversize bodies like them', async () => {
    const head = await handleOfflineApi('HEAD', '/api/health', undefined);
    expect(head.status).toBe(200);
    expect(head.body).toMatchObject({ status: 'ok' });
    const fastifyHead = await app.inject({ method: 'HEAD', url: '/api/health' });
    expect(fastifyHead.statusCode).toBe(200);

    const missing = await handleOfflineApi('POST', '/api/cards', undefined);
    expect(missing).toMatchObject({
      status: 400,
      body: { code: 'VALIDATION', detail: 'Request body must be valid JSON.' }
    });

    const oversizeBody = { sourceMarkdown: 'a'.repeat(1024 * 1024 + 10), difficulty: 50, unknown: 1 };
    const oversize = await handleOfflineApi('POST', '/api/generate', oversizeBody);
    expect(oversize).toMatchObject({ status: 413, body: { code: 'PAYLOAD_TOO_LARGE' } });
    const fastifyOversize = await app.inject({
      method: 'POST',
      url: '/api/generate',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(oversizeBody)
    });
    expect(fastifyOversize.statusCode).toBe(413);
    expect((oversize.body as { detail: string }).detail).toBe(fastifyOversize.json().detail);
  });

  it('keeps answer keys out of generate, test and learn replies (SEC-1)', async () => {
    const exercise = (await handleOfflineApi('POST', '/api/generate', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      difficulty: 50
    })).body as GenerateResponse;
    for (const key of FORBIDDEN_PUBLIC_KEYS) expect(allKeys(exercise), key).not.toContain(key);
    expect(JSON.stringify(exercise)).not.toMatch(/"answer"|"acceptedAnswers"|"expected"/);

    const config = { count: 8, types: ['written'], answerWith: 'term' } as const;
    const paper = (await handleOfflineApi('POST', '/api/test', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config,
      seed: 'offline-boundary'
    })).body as TestPaper;
    for (const key of FORBIDDEN_PUBLIC_KEYS) expect(allKeys(paper), key).not.toContain(key);
    const sent = new Set(allStrings(paper));
    for (const question of paper.questions) {
      if (question.type !== 'written') continue;
      const card = cards.find((c) => c.definition === question.prompt);
      if (card) expect(sent.has(card.term)).toBe(false);
    }

    const round = (await handleOfflineApi('POST', '/api/learn/round', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      seed: 'offline-boundary'
    })).body as LearnRound;
    for (const key of FORBIDDEN_PUBLIC_KEYS) expect(allKeys(round), key).not.toContain(key);

    // Grading replies carry the expected answers by design (the learner has
    // submitted), exactly as the server sends them; they are never stored.
    const graded = (await handleOfflineApi('POST', '/api/grade', {
      generationInput: { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 },
      exerciseId: exercise.exerciseId,
      answers: [{ blankId: exercise.blanks[0]!.blankId, value: '__wrong__' }]
    })).body as GradeResponse;
    expect(typeof graded.results[0]!.expected).toBe('string');
  });
});

// ── Page API through the worker transport ─────────────────────────────────────

type WorkerMessage = { id: number; method: string; path: string; body: unknown };

class FakeWorker {
  static calls: WorkerMessage[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  postMessage(data: WorkerMessage): void {
    FakeWorker.calls.push(data);
    void handleOfflineApi(data.method, data.path, data.body).then((reply) => {
      this.onmessage?.({ data: { id: data.id, status: reply.status, body: reply.body } });
    });
  }

  terminate(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  FakeWorker.calls = [];
  resetOfflineWorkerForTests();
});

describe('client API offline fallback', () => {
  it('falls back to the worker when the network fails, with the server reply', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const exercise = await generateCloze(GENERATION_INPUT);
    const direct = (await handleOfflineApi('POST', '/api/generate', GENERATION_INPUT)).body;
    expect(exercise).toEqual(direct);
    expect(FakeWorker.calls).toHaveLength(1);
    expect(FakeWorker.calls[0]).toMatchObject({ method: 'POST', path: '/api/generate' });

    const graded = await gradeAnswers({
      generationInput: GENERATION_INPUT,
      exerciseId: exercise.exerciseId,
      answers: exercise.blanks.map((blank) => ({ blankId: blank.blankId, value: 'x' }))
    });
    expect(graded.exerciseId).toBe(exercise.exerciseId);

    const { cards: fetched } = await fetchCards({ sourceMarkdown: SAMPLE_MARKDOWN });
    expect(fetched).toEqual(cards);

    const paper = await fetchTest({
      sourceMarkdown: SAMPLE_MARKDOWN,
      config: { count: 4, types: ['written', 'choice'], answerWith: 'term' },
      seed: 'page-offline'
    });
    expect(paper.questions).toHaveLength(4);
    const result = await gradeTest({
      sourceMarkdown: SAMPLE_MARKDOWN,
      config: { count: 4, types: ['written', 'choice'], answerWith: 'term' },
      seed: 'page-offline',
      testId: paper.testId,
      answers: {}
    });
    expect(result.testId).toBe(paper.testId);

    const round = await fetchLearnRound({ sourceMarkdown: SAMPLE_MARKDOWN, mastery: {}, seed: 'page-offline' });
    expect(round.questions.length).toBeGreaterThan(0);
    const check = await checkLearnAnswer({
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      cardId: round.questions[0]!.cardId,
      type: round.questions[0]!.type,
      response: cards.find((c) => c.id === round.questions[0]!.cardId)!.term
    });
    expect(check.correct).toBe(true);
  });

  it('uses the worker as the primary engine in a static hosting build', async () => {
    vi.stubEnv('VITE_STATIC_ENGINE', 'true');
    vi.stubGlobal('Worker', FakeWorker);
    const fetchMock = vi.fn(async () => Response.json({ unexpected: true }));
    vi.stubGlobal('fetch', fetchMock);

    const exercise = await generateCloze(GENERATION_INPUT);
    expect(exercise.blanks.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeWorker.calls[0]).toMatchObject({ method: 'POST', path: '/api/generate' });

    FakeWorker.calls = [];
    await expect(fetchHealth()).resolves.toMatchObject({ status: 'ok' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeWorker.calls[0]).toMatchObject({ method: 'GET', path: '/api/health' });
  });

  it('reports the health probe as down while the browser is offline in a static build', async () => {
    // The worker would always answer "ok", which would pin the connectivity
    // indicator to online on Pages/Cloudflare builds even with no network.
    vi.stubEnv('VITE_STATIC_ENGINE', 'true');
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { onLine: false });
    await expect(fetchHealth()).rejects.toBeInstanceOf(ApiError);
    expect(FakeWorker.calls).toHaveLength(0);
  });

  it('keeps worker problem details in a static hosting build', async () => {
    vi.stubEnv('VITE_STATIC_ENGINE', 'true');
    vi.stubGlobal('Worker', FakeWorker);
    await expect(generateCloze({ sourceMarkdown: 'just words', difficulty: 70 })).rejects.toMatchObject({
      status: 422,
      code: 'NO_ELIGIBLE_CANDIDATES'
    });
  });

  it('keeps worker problem details when the network is offline', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { onLine: false });
    await expect(generateCloze({ sourceMarkdown: 'just words', difficulty: 70 })).rejects.toMatchObject({
      status: 422,
      code: 'NO_ELIGIBLE_CANDIDATES'
    });
  });

  it('goes straight to the worker when the browser reports offline', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { onLine: false });
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);

    const exercise = await generateCloze(GENERATION_INPUT);
    expect(exercise.blanks.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never falls back for HTTP errors or the health probe', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ title: 'Validation failed', status: 400, code: 'VALIDATION', detail: 'bad input' }),
            { status: 400, headers: { 'Content-Type': 'application/problem+json' } }
          )
      )
    );
    await expect(generateCloze(GENERATION_INPUT)).rejects.toMatchObject({ status: 400 });
    expect(FakeWorker.calls).toHaveLength(0);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(fetchHealth()).rejects.toBeInstanceOf(ApiError);
    expect(FakeWorker.calls).toHaveLength(0);
  });

  it('keeps the old unreachable message when no worker is available', async () => {
    vi.stubGlobal('Worker', undefined);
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

  it('rejects with AbortError before any offline work when already aborted', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('navigator', { onLine: false });
    const controller = new AbortController();
    controller.abort();
    await expect(generateCloze(GENERATION_INPUT, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    });
    expect(FakeWorker.calls).toHaveLength(0);
  });
});

// ── Service worker behaviour (public/sw.js in a vm harness) ───────────────────

import { createContext, runInContext } from 'node:vm';

const ORIGIN = 'https://blanklearn.example';
const swSource = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');

type SwFetch = (input: unknown, init?: RequestInit) => Promise<Response>;

// One cache entry: the stored response plus the request headers it was
// stored under, so match() can model real Cache Storage Vary semantics —
// a response stored under `Vary: Origin` only answers requests whose
// Origin matches the storing request's, unless ignoreVary is passed. This
// is the behaviour that blanks the first offline reopen when a server
// stamps Vary: Origin on static replies: install-time fetches carry no
// Origin, the page's module-script requests do.
type StoreEntry = { response: Response; requestHeaders: Map<string, string> };

function fakeHeaders(init?: Record<string, string>) {
  const map = new Map<string, string>();
  for (const [name, value] of Object.entries(init ?? {})) map.set(name.toLowerCase(), value);
  return {
    has: (name: string) => map.has(name.toLowerCase()),
    get: (name: string) => map.get(name.toLowerCase()) ?? null,
    entries: () => new Map(map)
  };
}

function requestHeadersOf(input: unknown): Map<string, string> {
  if (typeof input === 'string') return new Map();
  const headers = (input as { headers?: { entries?: () => Map<string, string> } }).headers;
  return headers?.entries?.() ?? new Map();
}

function loadServiceWorker(fetchImpl: SwFetch, swPath = '/sw.js') {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const stores = new Map<string, Map<string, StoreEntry>>();
  const keyOf = (input: unknown, ignoreSearch: boolean): string => {
    const raw = typeof input === 'string' ? input : (input as { url: string }).url;
    const url = new URL(raw, ORIGIN);
    return ignoreSearch ? url.pathname : `${url.pathname}${url.search}`;
  };
  const cachesFor = (store: Map<string, StoreEntry>) => ({
    put: async (input: unknown, response: Response) => {
      store.set(keyOf(input, false), { response, requestHeaders: requestHeadersOf(input) });
    },
    match: async (input: unknown, options?: { ignoreSearch?: boolean; ignoreVary?: boolean }) => {
      let entry: StoreEntry | undefined;
      if (!options?.ignoreSearch) {
        entry = store.get(keyOf(input, false));
      } else {
        const wanted = keyOf(input, true);
        for (const [key, value] of store) {
          if (key.split('?')[0] === wanted) {
            entry = value;
            break;
          }
        }
      }
      if (!entry) return undefined;
      if (!options?.ignoreVary) {
        const vary = entry.response.headers.get('vary');
        if (vary) {
          const incoming = requestHeadersOf(input);
          for (const token of vary.split(',').map((part) => part.trim().toLowerCase())) {
            if (token === '*') return undefined;
            if ((incoming.get(token) ?? null) !== (entry.requestHeaders.get(token) ?? null)) {
              return undefined;
            }
          }
        }
      }
      return entry.response;
    },
    keys: async () => [...store.keys()].map((key) => ({ url: `${ORIGIN}${key}` })),
    delete: async (input: unknown) => store.delete(keyOf(input, false))
  });
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return cachesFor(stores.get(name)!);
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name)
  };
  let skippedWaiting = false;
  let claimed = false;
  const selfArg = {
    addEventListener: (type: string, cb: (event: Record<string, unknown>) => void) => {
      listeners.set(type, cb);
    },
    skipWaiting: async () => {
      skippedWaiting = true;
    },
    clients: {
      claim: async () => {
        claimed = true;
      }
    },
    location: { origin: ORIGIN, pathname: swPath }
  };
  const context = createContext({ self: selfArg, caches, fetch: fetchImpl, URL, Response, console });
  runInContext(swSource, context, { filename: 'sw.js' });

  async function dispatch(type: string, extra: Record<string, unknown> = {}) {
    const waits: Promise<unknown>[] = [];
    const event: Record<string, unknown> = {
      ...extra,
      waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)),
      respondWith: (p: Promise<unknown>) => {
        event.response = Promise.resolve(p);
      }
    };
    listeners.get(type)?.(event);
    await Promise.all(waits);
    return event;
  }
  const fakeRequest = (
    path: string,
    init: { method?: string; mode?: string; headers?: Record<string, string> } = {}
  ) => ({
    method: init.method ?? 'GET',
    mode: init.mode ?? 'cors',
    url: `${ORIGIN}${path}`,
    headers: fakeHeaders(init.headers)
  });
  return {
    dispatch,
    fakeRequest,
    stores,
    flags: () => ({ skippedWaiting, claimed })
  };
}

describe('service worker', () => {
  const shell = '<!doctype html><title>BlankLearn shell</title>';

  it('precaches the shell and built assets listed in precache.json on install', async () => {
    const precache = ['/index.html', '/assets/index-abc.js', '/assets/index-def.css'];
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(precache);
      return new Response(path === '/index.html' ? shell : `body:${path}`);
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    const cache = sw.stores.get('blanklearn-static-v1');
    expect(cache?.has('/index.html')).toBe(true);
    expect(cache?.has('/assets/index-abc.js')).toBe(true);
    expect(cache?.has('/assets/index-def.css')).toBe(true);
    expect(sw.flags().skippedWaiting).toBe(true);
  });

  it('scopes the shell and assets to a subdirectory deployment', async () => {
    let online = true;
    const base = '/BlankLearn/app/';
    const fetchImpl: SwFetch = async (input) => {
      if (!online) throw new TypeError('Failed to fetch');
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === `${base}precache.json`) return Response.json([`${base}index.html`, `${base}assets/index-abc.js`]);
      return new Response(path === `${base}index.html` ? shell : `body:${path}`);
    };
    const sw = loadServiceWorker(fetchImpl, `${base}sw.js`);
    await sw.dispatch('install');
    const cache = sw.stores.get('blanklearn-static-v1');
    expect(cache?.has(`${base}index.html`)).toBe(true);
    expect(cache?.has(`${base}assets/index-abc.js`)).toBe(true);
    online = false;
    const navigation = await sw.dispatch('fetch', {
      request: sw.fakeRequest(`${base}library`, { mode: 'navigate' })
    });
    expect(await ((await navigation.response) as Response).text()).toContain('BlankLearn shell');
    const asset = await sw.dispatch('fetch', { request: sw.fakeRequest(`${base}assets/index-abc.js`) });
    expect(await ((await asset.response) as Response).text()).toBe(`body:${base}assets/index-abc.js`);
  });

  it('serves the cached shell for a navigation when the network is gone', async () => {
    let online = true;
    const fetchImpl: SwFetch = async (input) => {
      if (!online) throw new TypeError('Failed to fetch');
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html']);
      return new Response(shell);
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    online = false;
    const event = await sw.dispatch('fetch', {
      request: sw.fakeRequest('/library', { mode: 'navigate' })
    });
    const response = (await event.response) as Response;
    expect(await response.text()).toContain('BlankLearn shell');
  });

  it('never caches a redirected shell, which browsers refuse for navigations', async () => {
    // Cloudflare static assets answers /index.html with a redirect to /.
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html']);
      const response = new Response(shell, { headers: { 'content-type': 'text/html' } });
      Object.defineProperty(response, 'redirected', { value: true });
      return response;
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    const stored = sw.stores.get('blanklearn-static-v1')?.get('/index.html')?.response;
    expect(stored?.redirected).toBe(false);
    expect(stored?.headers.get('content-type')).toBe('text/html');
    expect(await stored?.text()).toContain('BlankLearn shell');
  });

  it('does not cache a redirected shell from a later navigation either', async () => {
    // A real Response's redirected flag cannot survive clone(), so the fake
    // carries a plain body string, which the rewrite also accepts.
    const fakeRedirected = (): Response => {
      const response = {
        status: 200,
        ok: true,
        redirected: true,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: shell,
        clone: () => fakeRedirected(),
        text: async () => shell
      };
      return response as unknown as Response;
    };
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html']);
      if (path === '/index.html' || path === '/') return fakeRedirected();
      return new Response('Not found', { status: 404 });
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    const navigation = await sw.dispatch('fetch', { request: sw.fakeRequest('/', { mode: 'navigate' }) });
    await navigation.response;
    const stored = sw.stores.get('blanklearn-static-v1')?.get('/index.html')?.response;
    expect(stored?.redirected).toBe(false);
    expect(await stored?.clone().text()).toContain('BlankLearn shell');
  });

  it('does not keep the landing page as the offline app', async () => {
    let online = true;
    const sw = loadServiceWorker(async (input) => {
      if (!online) throw new TypeError('Failed to fetch');
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html']);
      return new Response(path === '/welcome/' ? 'landing page' : shell);
    });
    await sw.dispatch('install');
    const open = async (path: string) => {
      const event = await sw.dispatch('fetch', { request: sw.fakeRequest(path, { mode: 'navigate' }) });
      return ((await event.response) as Response).text();
    };
    expect(await open('/welcome/')).toBe('landing page');
    online = false;
    expect(await open('/')).toContain('BlankLearn shell');
  });

  it('never intercepts /api requests, so API data is never cached', async () => {
    const fetchImpl: SwFetch = async () => new Response('network');
    const sw = loadServiceWorker(fetchImpl);
    const post = await sw.dispatch('fetch', {
      request: sw.fakeRequest('/api/generate', { method: 'POST' })
    });
    expect(post.response).toBeUndefined();
    const health = await sw.dispatch('fetch', { request: sw.fakeRequest('/api/health') });
    expect(health.response).toBeUndefined();
  });

  it('never intercepts API requests under a subdirectory scope either', async () => {
    // The never-cache-API rule must apply the app's base path first:
    // /BlankLearn/app/api/health is an API request. Intercepting it would
    // put grading replies (which carry expected answers) in Cache Storage.
    const base = '/BlankLearn/app/';
    const fetchImpl: SwFetch = async () => new Response('network');
    const sw = loadServiceWorker(fetchImpl, `${base}sw.js`);
    const health = await sw.dispatch('fetch', { request: sw.fakeRequest(`${base}api/health`) });
    expect(health.response).toBeUndefined();
    const generate = await sw.dispatch('fetch', {
      request: sw.fakeRequest(`${base}api/generate`, { method: 'POST' })
    });
    expect(generate.response).toBeUndefined();
    const cache = sw.stores.get('blanklearn-static-v1');
    expect(cache?.size ?? 0).toBe(0);
  });

  it('serves hashed assets cache-first after the first fetch', async () => {
    let online = true;
    let assetFetches = 0;
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json([]);
      if (!online) throw new TypeError('Failed to fetch');
      assetFetches += 1;
      return new Response('asset-body');
    };
    const sw = loadServiceWorker(fetchImpl);
    const request = sw.fakeRequest('/assets/index-abc.js');
    const first = await sw.dispatch('fetch', { request });
    expect(await ((await first.response) as Response).text()).toBe('asset-body');
    online = false;
    const second = await sw.dispatch('fetch', { request });
    expect(await ((await second.response) as Response).text()).toBe('asset-body');
    expect(assetFetches).toBe(1);
  });

  /** A network whose browser cache keeps `path`'s 404, as after a deploy that was still spreading. */
  function stuckOn404(path: string, stillMissing = false) {
    const calls: string[] = [];
    const fetchImpl: SwFetch = async (input, init) => {
      const asked = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (asked === '/precache.json') return Response.json(['/index.html', path]);
      if (asked !== path) return new Response(shell);
      const cache = init?.cache ?? 'default';
      calls.push(cache);
      return cache === 'reload' && !stillMissing
        ? new Response('asset-body')
        : new Response('Not found', { status: 404 });
    };
    return { calls, fetchImpl };
  }

  it('gets past a 404 the browser saved for an asset, when a page asks for it', async () => {
    const path = '/assets/Settings-new.js';
    const { calls, fetchImpl } = stuckOn404(path);
    const sw = loadServiceWorker(fetchImpl);
    const request = sw.fakeRequest(path);
    for (let visit = 0; visit < 2; visit += 1) {
      const reply = (await (await sw.dispatch('fetch', { request })).response) as Response;
      expect(reply.status).toBe(200);
    }
    expect(calls).toEqual(['default', 'reload']);
  });

  it('gets past a saved 404 while storing the app for offline use', async () => {
    const path = '/assets/Settings-new.js';
    const { calls, fetchImpl } = stuckOn404(path);
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    expect(sw.stores.get('blanklearn-static-v1')!.has(path)).toBe(true);
    expect(calls).toEqual(['default', 'reload']);
  });

  it('asks only once more for an asset that is really missing, and never stores the 404', async () => {
    const path = '/assets/Settings-old.js';
    const { calls, fetchImpl } = stuckOn404(path, true);
    const sw = loadServiceWorker(fetchImpl);
    const reply = (await (await sw.dispatch('fetch', { request: sw.fakeRequest(path) })).response) as Response;
    expect(reply.status).toBe(404);
    expect(calls).toEqual(['default', 'reload']);
    expect(sw.stores.get('blanklearn-static-v1')!.has(path)).toBe(false);
  });

  it('serves precached assets offline even when the server stamped Vary: Origin on them', async () => {
    // The Fastify dev server's global CORS plugin stamped Vary: Origin on
    // every static reply. Install-time fetches carry no Origin header, but a
    // page's module-script requests do, so real Cache Storage matching would
    // miss the precached copy and the first offline reopen rendered nothing.
    let online = true;
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html', '/assets/index-abc.js']);
      if (!online) throw new TypeError('Failed to fetch');
      const headers = path.startsWith('/assets/') ? { vary: 'Origin' } : undefined;
      return new Response(path === '/index.html' ? shell : `body:${path}`, { headers });
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    online = false;
    const event = await sw.dispatch('fetch', {
      request: sw.fakeRequest('/assets/index-abc.js', { headers: { origin: ORIGIN } })
    });
    const response = (await event.response) as Response;
    expect(await response.text()).toBe('body:/assets/index-abc.js');

    // Harness sanity check: without the worker's ignoreVary, this really is a miss.
    const cache = sw.stores.get('blanklearn-static-v1')!;
    const entry = cache.get('/assets/index-abc.js')!;
    expect(entry.response.headers.get('vary')).toBe('Origin');
  });

  it('prunes assets a new deploy no longer lists and reuses unchanged ones', async () => {
    const fetches = new Map<string, number>();
    let manifest = ['/index.html', '/assets/app-aaa.js', '/assets/old-bbb.js'];
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(manifest);
      fetches.set(path, (fetches.get(path) ?? 0) + 1);
      return new Response(path === '/index.html' ? shell : `body:${path}`);
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    await sw.dispatch('activate');
    const cache = sw.stores.get('blanklearn-static-v1')!;
    expect(cache.has('/assets/old-bbb.js')).toBe(true);

    // The next deploy drops old-bbb.js from the build and adds new-ccc.js.
    manifest = ['/index.html', '/assets/app-aaa.js', '/assets/new-ccc.js'];
    await sw.dispatch('install');
    await sw.dispatch('activate');
    expect(cache.has('/assets/old-bbb.js')).toBe(false);
    expect(cache.has('/assets/new-ccc.js')).toBe(true);
    expect(cache.has('/assets/app-aaa.js')).toBe(true);
    // Content-hashed and unchanged: reused from the cache, not downloaded again.
    expect(fetches.get('/assets/app-aaa.js')).toBe(1);
    // The shell is not content-hashed: refreshed on every install.
    expect(fetches.get('/index.html')).toBe(2);
  });

  it('repairs a failed install-time lazy chunk on a later connection without redownloading cached entries', async () => {
    const missing = '/assets/dashboard-new.js';
    const cached = '/assets/app-stable.js';
    const manifest = ['/index.html', cached, missing];
    const calls = new Map<string, number>();
    let weakConnection = true;
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      calls.set(path, (calls.get(path) ?? 0) + 1);
      if (path === '/precache.json') return Response.json(manifest);
      if (weakConnection && path === missing) return new Response('Unavailable', { status: 503 });
      return new Response(path === '/index.html' ? shell : `body:${path}`);
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    await sw.dispatch('activate');
    const cache = sw.stores.get('blanklearn-static-v1')!;
    expect(cache.has(missing)).toBe(false);
    expect(sw.flags().claimed).toBe(true);

    weakConnection = false;
    const countBefore = calls.get('/precache.json')!;
    await Promise.all([
      sw.dispatch('message', { data: 'blanklearn-repair-precache' }),
      sw.dispatch('message', { data: 'blanklearn-repair-precache' })
    ]);
    expect(cache.has(missing)).toBe(true);
    expect(calls.get(missing)).toBe(2);
    expect(calls.get(cached)).toBe(1);
    expect(calls.get('/index.html')).toBe(1);
    // Simultaneous pages share one repair rather than two downloads.
    expect(calls.get('/precache.json')).toBe(countBefore);
    const beforeHealthyRepair = new Map(calls);
    await sw.dispatch('message', { data: 'blanklearn-repair-precache' });
    expect(calls).toEqual(beforeHealthyRepair);
  });

  it('recovers the manifest after fallback install, skipping non-static entries', async () => {
    let manifestAvailable = false;
    const asset = '/BlankLearn/app/assets/dashboard-new.js';
    const requestPaths: string[] = [];
    const fetchImpl: SwFetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      requestPaths.push(path);
      if (path.endsWith('/precache.json')) {
        if (!manifestAvailable) throw new TypeError('Failed to fetch');
        return Response.json([asset, '/BlankLearn/app/api/generate', '/api/health', '/assets/other.js', 'https://example.com/x.js']);
      }
      return new Response(path === asset ? 'lazy module' : shell);
    };
    const sw = loadServiceWorker(fetchImpl, '/BlankLearn/app/sw.js');
    await sw.dispatch('install');
    const cache = sw.stores.get('blanklearn-static-v1')!;
    expect(cache.has(asset)).toBe(false);
    manifestAvailable = true;
    requestPaths.length = 0;
    await Promise.all([
      sw.dispatch('message', { data: 'blanklearn-repair-precache' }),
      sw.dispatch('message', { data: 'blanklearn-repair-precache' })
    ]);
    expect(requestPaths).toEqual(['/BlankLearn/app/precache.json', asset]);
    expect(cache.has(asset)).toBe(true);
    requestPaths.length = 0;
    await sw.dispatch('message', { data: 'blanklearn-repair-precache' });
    expect(requestPaths).toEqual([]);
  });

  it('does not prune when the precache list is unreachable at activate', async () => {
    let online = true;
    const fetchImpl: SwFetch = async (input) => {
      if (!online) throw new TypeError('Failed to fetch');
      const path = new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).pathname;
      if (path === '/precache.json') return Response.json(['/index.html']);
      return new Response(path === '/index.html' ? shell : `body:${path}`);
    };
    const sw = loadServiceWorker(fetchImpl);
    await sw.dispatch('install');
    // A runtime-cached asset the manifest does not list: pruning would drop
    // it, so it proves pruning stayed off while the list was unreachable.
    const fetched = await sw.dispatch('fetch', { request: sw.fakeRequest('/assets/runtime-xyz.js') });
    await fetched.response;
    const cache = sw.stores.get('blanklearn-static-v1')!;
    expect(cache.has('/assets/runtime-xyz.js')).toBe(true);
    online = false;
    await sw.dispatch('activate');
    expect(cache.has('/assets/runtime-xyz.js')).toBe(true);
    expect(cache.has('/index.html')).toBe(true);
  });
});

describe('PWA assets and static cache headers', () => {
  it('ships an installable manifest with 192 and 512 icons that exist', () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), 'public', 'manifest.webmanifest'), 'utf8')
    ) as {
      name: string;
      start_url: string;
      scope: string;
      display: string;
      icons: Array<{ src: string; sizes: string; type?: string }>;
    };
    expect(manifest.name).toBe('BlankLearn');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    for (const icon of manifest.icons) {
      if (icon.src.startsWith('/')) {
        expect(readFileSync(join(process.cwd(), 'public', icon.src), 'utf8').length).toBeGreaterThan(0);
      }
    }
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('/manifest.webmanifest');
  });

  it('maps shell paths to no-cache and hashed assets to immutable', () => {
    expect(cacheControlForPath('/sw.js')).toBe('no-cache');
    expect(cacheControlForPath('/precache.json')).toBe('no-cache');
    expect(cacheControlForPath('/manifest.webmanifest')).toBe('no-cache');
    expect(cacheControlForPath('/index.html')).toBe('no-cache');
    expect(cacheControlForPath('/assets/index-abc123.js')).toContain('immutable');
    expect(cacheControlForPath('/logo.svg')).toBeNull();
  });

  it('stamps those headers when the Worker serves static assets', async () => {
    const env: Env = {
      ASSETS: {
        fetch: async () => new Response('asset-body', { headers: { 'content-type': 'text/javascript' } })
      }
    };
    const sw = await workerEntry.fetch(new Request(`${ORIGIN}/sw.js`), env);
    expect(sw.headers.get('cache-control')).toBe('no-cache');
    const asset = await workerEntry.fetch(new Request(`${ORIGIN}/assets/index-abc.js`), env);
    expect(asset.headers.get('cache-control')).toContain('immutable');
  });
});

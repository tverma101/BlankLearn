import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import worker, { type Env } from '../../src/server/worker.js';
import { SAMPLE_MARKDOWN } from '../../src/client/sample.js';
import type { GenerateResponse } from '../../src/core/types.js';

// The Worker (Freebuff Sites / Cloudflare) and the Fastify server share one
// route table; these checks send each request to both and expect the same reply.
const ORIGIN = 'https://blanklearn.example';
const assetRequests: string[] = [];
const env: Env = {
  ASSETS: {
    fetch: async (request) => {
      assetRequests.push(new URL(request.url).pathname);
      return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    }
  }
};

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

type Call = { method: 'GET' | 'POST' | 'PUT'; url: string; body?: string; contentType?: string };

async function both(call: Call) {
  const headers: Record<string, string> = {};
  if (call.body !== undefined) headers['content-type'] = call.contentType ?? 'application/json';
  const fromFastify = await app.inject({ method: call.method, url: call.url, headers, payload: call.body });
  const fromWorker = await worker.fetch(new Request(ORIGIN + call.url, { method: call.method, headers, body: call.body }), env);
  const workerText = await fromWorker.text();
  return {
    fastify: { status: fromFastify.statusCode, type: String(fromFastify.headers['content-type']).split(';')[0], body: JSON.parse(fromFastify.body) },
    worker: { status: fromWorker.status, type: fromWorker.headers.get('content-type')?.split(';')[0], body: JSON.parse(workerText) }
  };
}

const json = (value: unknown) => JSON.stringify(value);

describe('Worker entry matches the Fastify server', () => {
  it.each<[string, Call]>([
    ['health', { method: 'GET', url: '/api/health' }],
    ['generate', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }) }],
    ['cards', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: SAMPLE_MARKDOWN }) }],
    ['test paper', { method: 'POST', url: '/api/test', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, config: { count: 6, types: ['written', 'choice'], answerWith: 'term' }, seed: 'a' }) }],
    ['learn round', { method: 'POST', url: '/api/learn/round', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, mastery: {}, seed: 'a' }) }],
    ['schema failure', { method: 'POST', url: '/api/generate', body: json({ difficulty: 50 }) }],
    ['no cards', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: 'just words' }) }],
    ['wrong media type', { method: 'POST', url: '/api/generate', body: 'sourceMarkdown=x', contentType: 'application/x-www-form-urlencoded' }],
    ['malformed JSON', { method: 'POST', url: '/api/generate', body: '{"sourceMarkdown":' }],
    ['unknown route', { method: 'GET', url: '/api/nope?x=1' }],
    ['wrong method', { method: 'GET', url: '/api/generate' }]
  ])('%s', async (_name, call) => {
    const { fastify, worker: fromWorker } = await both(call);
    expect(fromWorker).toEqual(fastify);
  });

  it('grades a generated exercise the same way, without answers in the generate reply', async () => {
    const generationInput = { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 };
    const generated = await worker.fetch(
      new Request(`${ORIGIN}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: json(generationInput) }),
      env
    );
    const exercise = (await generated.json()) as GenerateResponse;
    expect(JSON.stringify(exercise)).not.toMatch(/"answer"|"acceptedAnswers"|"expected"/);
    const body = json({ generationInput, exerciseId: exercise.exerciseId, answers: [{ blankId: exercise.blanks[0]!.blankId, value: 'x' }] });
    const { fastify, worker: fromWorker } = await both({ method: 'POST', url: '/api/grade', body });
    expect(fromWorker.status).toBe(200);
    expect(fromWorker).toEqual(fastify);
  });

  it('refuses a body over 1 MiB with 413', async () => {
    const body = json({ sourceMarkdown: 'a'.repeat(1024 * 1024 + 10), difficulty: 50 });
    const { fastify, worker: fromWorker } = await both({ method: 'POST', url: '/api/generate', body });
    expect(fromWorker.status).toBe(413);
    expect(fromWorker).toEqual(fastify);
  });

  it('serves everything outside /api from the static assets', async () => {
    assetRequests.length = 0;
    const page = await worker.fetch(new Request(`${ORIGIN}/`), env);
    expect(page.headers.get('content-type')).toBe('text/html');
    await worker.fetch(new Request(`${ORIGIN}/assets/index.js`), env);
    await worker.fetch(new Request(`${ORIGIN}/apix`), env);
    expect(assetRequests).toEqual(['/', '/assets/index.js', '/apix']);
  });
});

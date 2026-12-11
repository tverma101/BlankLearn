import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import worker, { type Env } from '../../src/server/worker.js';

const ORIGIN = 'https://blanklearn.example';
const env: Env = {
  ASSETS: {
    fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
  },
};

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

const GEN_BODY = JSON.stringify({
  sourceMarkdown: 'Mitochondria produce ATP through oxidative phosphorylation in the cell.',
  difficulty: 65,
});

async function both(method: string, url: string, body?: string, contentType?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = contentType ?? 'application/json';
  const fromFastify = await app.inject({ method, url, headers, payload: body });
  const fromWorker = await worker.fetch(
    new Request(ORIGIN + url, { method, headers, body }),
    env,
  );
  return {
    fastify: { status: fromFastify.statusCode, body: fromFastify.body, length: fromFastify.headers['content-length'] },
    worker: { status: fromWorker.status, body: await fromWorker.text(), length: fromWorker.headers.get('content-length') },
  };
}

describe('Fastify and Worker reply identically', () => {
  it('accepts a vendor +json media type for generation', async () => {
    const { fastify, worker: fromWorker } = await both('POST', '/api/generate', GEN_BODY, 'application/vnd.api+json');
    expect(fastify.status).toBe(200);
    expect(fromWorker.status).toBe(fastify.status);
    expect(JSON.parse(fromWorker.body)).toEqual(JSON.parse(fastify.body));
  });

  it('rejects malformed vendor +json the same way', async () => {
    const { fastify, worker: fromWorker } = await both('POST', '/api/generate', '{oops', 'application/vnd.api+json');
    expect(fastify.status).toBe(400);
    expect(fromWorker.status).toBe(fastify.status);
    expect(JSON.parse(fromWorker.body)).toEqual(JSON.parse(fastify.body));
  });

  it('refuses an over-limit vendor +json body with 413 on both', async () => {
    const big = JSON.stringify({ sourceMarkdown: 'x'.repeat(1024 * 1024 + 10), difficulty: 65 });
    const { fastify, worker: fromWorker } = await both('POST', '/api/generate', big, 'application/vnd.api+json');
    expect(fastify.status).toBe(413);
    expect(fromWorker.status).toBe(413);
  });

  it('answers HEAD /api/health with 200 and no body on both', async () => {
    const { fastify, worker: fromWorker } = await both('HEAD', '/api/health');
    expect(fastify.status).toBe(200);
    expect(fastify.body).toBe('');
    expect(fromWorker.status).toBe(200);
    expect(fromWorker.body).toBe('');
    expect(fromWorker.length).toBe(fastify.length);
  });
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import worker from '../../src/server/worker.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer();
});
afterAll(() => app.close());

it('answers HEAD /api/health the same way on Fastify and the Worker', async () => {
  const fastify = await app.inject({ method: 'HEAD', url: '/api/health' });
  const reply = await worker.fetch(new Request('https://blanklearn.example/api/health', { method: 'HEAD' }), {
    ASSETS: { fetch: async () => new Response('') }
  });
  expect(reply.status).toBe(fastify.statusCode);
  expect(await reply.text()).toBe(fastify.body);
  expect(reply.headers.get('content-length')).toBe(fastify.headers['content-length']);
});

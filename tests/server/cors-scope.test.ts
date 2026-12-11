import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';

// CORS exists for one scenario: a local-development client on another
// localhost port calling the JSON API. It must stay scoped to /api: when the
// plugin was registered globally it stamped `Vary: Origin` on every static
// reply too, and precached copies of built assets then failed Cache Storage
// matching for the page's own module-script requests (they carry an Origin
// header the service worker's install-time fetches do not), blanking the
// first offline reopen.

const LOCALHOST_ORIGIN = 'http://localhost:5173';

let app: FastifyInstance;
let fixture: string;
beforeAll(async () => {
  fixture = mkdtempSync(join(tmpdir(), 'blanklearn-cors-'));
  mkdirSync(join(fixture, 'assets'));
  writeFileSync(join(fixture, 'index.html'), '<!doctype html><title>fixture</title>');
  writeFileSync(join(fixture, 'assets', 'index-abc123.js'), 'console.log(1)');
  app = await buildServer({ clientDist: fixture });
});
afterAll(async () => {
  await app.close();
  rmSync(fixture, { recursive: true, force: true });
});

describe('CORS is scoped to the API', () => {
  it('still answers API requests and preflights with CORS headers', async () => {
    const api = await app.inject({ method: 'GET', url: '/api/health', headers: { origin: LOCALHOST_ORIGIN } });
    expect(api.statusCode).toBe(200);
    expect(api.headers['access-control-allow-origin']).toBe(LOCALHOST_ORIGIN);

    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/generate',
      headers: {
        origin: LOCALHOST_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type'
      }
    });
    expect([200, 204]).toContain(preflight.statusCode);
    expect(preflight.headers['access-control-allow-origin']).toBe(LOCALHOST_ORIGIN);
  });

  it('stamps no CORS or Vary headers on static files or the SPA shell', async () => {
    for (const path of ['/index.html', '/assets/index-abc123.js']) {
      const response = await app.inject({ method: 'GET', url: path, headers: { origin: LOCALHOST_ORIGIN } });
      expect(response.statusCode, path).toBe(200);
      expect(response.headers['access-control-allow-origin'], path).toBeUndefined();
      expect(response.headers.vary, path).toBeUndefined();
    }

    const document = await app.inject({
      method: 'GET',
      url: '/library',
      headers: { accept: 'text/html', origin: LOCALHOST_ORIGIN }
    });
    expect(document.statusCode).toBe(200);
    expect(document.headers.vary).toBeUndefined();
  });

  it('keeps API error replies in problem+json shape', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ difficulty: 50 })
    });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ code: 'VALIDATION' });
  });
});

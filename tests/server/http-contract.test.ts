import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';

const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const SOURCE = 'The powerhouse of the cell is the mitochondria and it makes ATP.';
const JSON_BODY = JSON.stringify({ sourceMarkdown: SOURCE, difficulty: 50 });

let app: FastifyInstance;
let clientDist: string;

beforeAll(async () => {
  clientDist = mkdtempSync(join(tmpdir(), 'blanklearn-http-'));
  writeFileSync(join(clientDist, 'index.html'), '<!doctype html><title>fixture shell</title>');
  writeFileSync(join(clientDist, 'app.js'), 'console.log("fixture asset");');
  app = await buildServer({ clientDist });
});

afterAll(async () => {
  await app.close();
  rmSync(clientDist, { recursive: true, force: true });
});

function isProblem(response: { headers: Record<string, unknown>; body: string }): boolean {
  return String(response.headers['content-type'] ?? '').startsWith('application/problem+json');
}

function expectProblem(response: { statusCode: number; headers: Record<string, unknown>; body: string }, status: number) {
  expect(response.statusCode).toBe(status);
  expect(isProblem(response)).toBe(true);
  expect(String(response.headers['cache-control'] ?? '')).toContain('no-store');
}

describe('SPA document fallback', () => {
  it('serves the app shell only to navigational HTML requests', async () => {
    for (const path of ['/library', '/set/abc?tab=cards', '/a/deep/app/route']) {
      const response = await app.inject({
        method: 'GET',
        url: path,
        headers: { accept: HTML_ACCEPT }
      });
      expect(response.statusCode, path).toBe(200);
      expect(String(response.headers['content-type'])).toContain('text/html');
      expect(response.body, path).toContain('fixture shell');
    }

    const xhtml = await app.inject({
      method: 'GET',
      url: '/library',
      headers: { accept: 'application/xhtml+xml' }
    });
    expect(xhtml.statusCode).toBe(200);
    expect(xhtml.body).toContain('fixture shell');
  });

  it('answers HEAD navigations like GET, without a body', async () => {
    const response = await app.inject({
      method: 'HEAD',
      url: '/library',
      headers: { accept: HTML_ACCEPT }
    });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers['content-type'])).toContain('text/html');
    expect(response.body).toBe('');
  });

  it('does not turn non-document requests into HTML', async () => {
    for (const accept of ['*/*', 'application/json', 'text/html;q=0', undefined]) {
      const response = await app.inject({
        method: 'GET',
        url: '/library',
        ...(accept ? { headers: { accept } } : {})
      });
      expect(response.statusCode, accept).toBe(404);
      expectProblem(response, 404);
      expect(response.body).not.toContain('fixture shell');
    }
  });

  it('serves real static files and never falls back for missing assets', async () => {
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('fixture shell');

    const asset = await app.inject({ method: 'GET', url: '/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(String(asset.headers['content-type'])).toContain('javascript');

    const missing = [
      '/missing-asset.js',
      '/missing-asset.JS',
      '/missing.css',
      '/missing.map',
      '/missing.png',
      '/missing.json',
      '/missing.woff2',
      '/missing.wasm',
      '/missing.webmanifest',
      '/missing.svg',
      '/missing.ico',
      '/nested/missing.js',
      '/.env',
      '/foo.',
      '/assets/missing'
    ];
    for (const path of missing) {
      const response = await app.inject({
        method: 'GET',
        url: path,
        headers: { accept: HTML_ACCEPT }
      });
      expect(response.statusCode, path).toBe(404);
      expectProblem(response, 404);
      expect(response.body, path).not.toContain('fixture shell');
    }

    const head = await app.inject({
      method: 'HEAD',
      url: '/missing-asset.js',
      headers: { accept: HTML_ACCEPT }
    });
    expectProblem(head, 404);
    expect(head.body).toBe('');
  });

  it('rejects malformed traversal-like paths rather than serving the shell', async () => {
    const paths = [
      '/%2e%2e/%2e%2e/etc/passwd.js',
      '/..%2f..%2fetc%2fpasswd.js',
      '/%5c..%5cetc%5cpasswd',
      '//evil.example/library',
      '/%00',
      '/foo//bar'
    ];
    for (const path of paths) {
      const response = await app.inject({
        method: 'GET',
        url: path,
        headers: { accept: HTML_ACCEPT }
      });
      expect(response.statusCode, path).toBe(404);
      expectProblem(response, 404);
      expect(response.body, path).not.toContain('fixture shell');
    }
  });

  it('never serves filesystem content for encoded traversal', async () => {
    for (const path of ['/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fetc/passwd']) {
      const response = await app.inject({
        method: 'GET',
        url: path,
        headers: { accept: HTML_ACCEPT }
      });
      expect([200, 404], path).toContain(response.statusCode);
      expect(response.body, path).not.toMatch(/root:|\/bin\/(?:ba)?sh/);
      if (response.statusCode === 200) {
        expect(String(response.headers['content-type']), path).toContain('text/html');
        expect(response.body, path).toContain('fixture shell');
      } else {
        expectProblem(response, 404);
      }
    }
  });
});

describe('routing and content-type order', () => {
  it('answers unknown routes with 404 regardless of body content type', async () => {
    const cases: Array<{ method: 'POST' | 'PUT' | 'HEAD'; url: string; contentType?: string; body?: string }> = [
      { method: 'POST', url: '/api/nope', contentType: 'text/plain', body: 'hello' },
      { method: 'POST', url: '/api/nope', contentType: 'application/json', body: '{}' },
      { method: 'POST', url: '/api/nope', contentType: 'application/x-www-form-urlencoded', body: 'a=b' },
      { method: 'POST', url: '/missing-asset.js', contentType: 'text/plain', body: 'hello' },
      { method: 'POST', url: '/api/nope', contentType: 'application/json; charset=iso-8859-1', body: '{}' },
      { method: 'PUT', url: '/api/nope', contentType: 'text/plain', body: 'hello' },
      { method: 'HEAD', url: '/api/nope' }
    ];
    for (const call of cases) {
      const response = await app.inject({
        method: call.method,
        url: call.url,
        ...(call.contentType ? { headers: { 'content-type': call.contentType } } : {}),
        ...(call.body === undefined ? {} : { payload: call.body })
      });
      expect(response.statusCode, `${call.method} ${call.url} ${call.contentType}`).toBe(404);
      expectProblem(response, 404);
      if (call.method === 'HEAD') {
        expect(response.body).toBe('');
      } else {
        expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
      }
    }

    const api = await app.inject({
      method: 'GET',
      url: '/api/nope',
      headers: { accept: HTML_ACCEPT }
    });
    expectProblem(api, 404);
  });

  it('still rejects non-JSON bodies on real POST routes with 415', async () => {
    for (const contentType of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x'
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        headers: { 'content-type': contentType },
        payload: JSON_BODY
      });
      expect(response.statusCode, contentType).toBe(415);
      expectProblem(response, 415);
      expect(response.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    }

    const missing = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: JSON_BODY
    });
    expectProblem(missing, 415);
  });
});

describe('JSON charset', () => {
  it('keeps UTF-8 JSON success responses byte-identical', async () => {
    const baseline = await app.inject({
      method: 'POST',
      url: '/api/generate',
      headers: { 'content-type': 'application/json' },
      payload: JSON_BODY
    });
    expect(baseline.statusCode).toBe(200);
    expect(baseline.body).toContain('"exerciseId"');

    for (const contentType of [
      'application/json; charset=utf-8',
      'application/json;charset="UTF-8"',
      'application/json; charset=UTF8',
      'Application/JSON; Charset=UTF-8',
      'application/json; charset=utf-8; profile=compact'
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        headers: { 'content-type': contentType },
        payload: JSON_BODY
      });
      expect(response.statusCode, contentType).toBe(200);
      expect(response.body, contentType).toBe(baseline.body);
    }
  });

  it('rejects declared non-UTF-8 or ambiguous charsets before parsing', async () => {
    const invalid = [
      'application/json; charset=iso-8859-1',
      'application/json; charset=ISO-8859-1',
      'application/json; charset=utf-16',
      'application/json; charset=utf-16le',
      'application/json; charset=us-ascii',
      'application/json; charset=windows-1252',
      'application/json; charset=latin1',
      'application/json; charset=',
      'application/json; charset',
      'application/json; charset="utf-8',
      'application/json; charset=utf-8; charset=iso-8859-1'
    ];
    for (const contentType of invalid) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        headers: { 'content-type': contentType },
        payload: JSON_BODY
      });
      expect(response.statusCode, contentType).toBe(415);
      expectProblem(response, 415);
      expect(response.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
      expect((response.json() as { detail?: string }).detail).toMatch(/UTF-8/i);
    }
  });
});

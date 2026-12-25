import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import worker, { type Env } from '../../src/server/worker.js';
import { BODY_LIMIT_BYTES } from '../../src/server/routes.js';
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

/** Sixty-card notes: an "all 60" practice test sits past the old 50-question limit. */
const BIG_DECK_MARKDOWN = Array.from({ length: 60 }, (_v, i) => `- **Topic${i}x** means explanation number ${i} for lesson ${i}.`).join('\n');

/** Past the 200-card cap: the reply must say so, identically on both servers. */
const CAPPED_MARKDOWN = Array.from({ length: 205 }, (_v, i) => `- **Topic${i}x** means explanation number ${i} for lesson ${i}.`).join('\n');

describe('Worker entry matches the Fastify server', () => {
  it.each<[string, Call]>([
    ['health', { method: 'GET', url: '/api/health' }],
    ['generate', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }) }],
    ['cards', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: SAMPLE_MARKDOWN }) }],
    ['cards past the cap', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: CAPPED_MARKDOWN }) }],
    ['test paper', { method: 'POST', url: '/api/test', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, config: { count: 6, types: ['written', 'choice'], answerWith: 'term' }, seed: 'a' }) }],
    ['test paper all-deck 60', { method: 'POST', url: '/api/test', body: json({ sourceMarkdown: BIG_DECK_MARKDOWN, config: { count: 60, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' }, seed: 'a' }) }],
    ['test count above deck cap', { method: 'POST', url: '/api/test', body: json({ sourceMarkdown: BIG_DECK_MARKDOWN, config: { count: 201, types: ['written'], answerWith: 'term' }, seed: 'a' }) }],
    ['learn round', { method: 'POST', url: '/api/learn/round', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, mastery: {}, seed: 'a' }) }],
    ['schema failure', { method: 'POST', url: '/api/generate', body: json({ difficulty: 50 }) }],
    ['no cards', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: 'just words' }) }],
    ['wrong media type', { method: 'POST', url: '/api/generate', body: 'sourceMarkdown=x', contentType: 'application/x-www-form-urlencoded' }],
    ['non-application +json', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'text/foo+json' }],
    ['empty +json subtype', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/+json' }],
    ['slash in +json subtype', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/foo/bar+json' }],
    ['malformed JSON', { method: 'POST', url: '/api/generate', body: '{"sourceMarkdown":' }],
    ['unknown route', { method: 'GET', url: '/api/nope?x=1' }],
    ['unknown route text/plain', { method: 'POST', url: '/api/nope', body: 'hello', contentType: 'text/plain' }],
    ['unknown route form', { method: 'POST', url: '/api/nope', body: 'a=b', contentType: 'application/x-www-form-urlencoded' }],
    ['unknown non-api text/plain', { method: 'POST', url: '/missing-asset.js', body: 'hello', contentType: 'text/plain' }],
    ['unknown route wrong charset', { method: 'POST', url: '/api/nope', body: '{}', contentType: 'application/json; charset=iso-8859-1' }],
    ['wrong charset', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/json; charset=iso-8859-1' }],
    ['malformed charset', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/json; charset="utf-8' }],
    ['utf8 charset', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/json; charset=utf-8' }],
    ['vendor +json', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 50 }), contentType: 'application/vnd.blanklearn+json' }],
    ['wrong method', { method: 'GET', url: '/api/generate' }],
    ['deep blockquote cards', { method: 'POST', url: '/api/cards', body: json({ sourceMarkdown: '> '.repeat(2000) + 'photosynthesis chloroplast energy.' }) }],
    ['deep blockquote generate', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: '> '.repeat(2000) + 'photosynthesis chloroplast energy.', difficulty: 85 }) }],
    ['bracket-dense generate', { method: 'POST', url: '/api/generate', body: json({ sourceMarkdown: '['.repeat(5000) + ' photosynthesis ' + ']'.repeat(5000), difficulty: 85 }) }],
    [
      'oversized edits.changed map',
      {
        method: 'POST',
        url: '/api/cards',
        body: json({
          sourceMarkdown: SAMPLE_MARKDOWN,
          edits: {
            changed: Object.fromEntries(
              Array.from({ length: 1_001 }, (_, i) => [
                `card_${i.toString(16).padStart(16, '0')}`,
                { term: `T${i}`, definition: `D${i}` }
              ])
            )
          }
        })
      }
    ],
    [
      'oversized learn mastery map',
      {
        method: 'POST',
        url: '/api/learn/round',
        body: json({
          sourceMarkdown: SAMPLE_MARKDOWN,
          mastery: Object.fromEntries(
            Array.from({ length: 1_001 }, (_, i) => [`card_${i.toString(16).padStart(16, '0')}`, 1])
          ),
          seed: 'a'
        })
      }
    ],
    [
      'oversized test grade answers map',
      {
        method: 'POST',
        url: '/api/test/grade',
        body: json({
          sourceMarkdown: SAMPLE_MARKDOWN,
          config: { count: 4, types: ['written'], answerWith: 'term' },
          seed: 'a',
          testId: 'test_0123456789abcdef',
          answers: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`q${i + 1}`, 'x']))
        })
      }
    ]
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

  it('enforces entry-count caps on valid edits.changed, mastery, and test answers maps', async () => {
    const validCardId = (i: number) => `card_${i.toString(16).padStart(16, '0')}`;
    const cases: Array<[Call, string]> = [
      [
        {
          method: 'POST',
          url: '/api/cards',
          body: json({
            sourceMarkdown: SAMPLE_MARKDOWN,
            edits: {
              changed: Object.fromEntries(
                Array.from({ length: 1_001 }, (_, i) => [validCardId(i), { term: `T${i}`, definition: `D${i}` }])
              )
            }
          })
        },
        'cannot exceed 1000 entries'
      ],
      [
        {
          method: 'POST',
          url: '/api/learn/round',
          body: json({
            sourceMarkdown: SAMPLE_MARKDOWN,
            mastery: Object.fromEntries(Array.from({ length: 1_001 }, (_, i) => [validCardId(i), 1])),
            seed: 'a'
          })
        },
        'cannot exceed 1000 entries'
      ],
      [
        {
          method: 'POST',
          url: '/api/test/grade',
          body: json({
            sourceMarkdown: SAMPLE_MARKDOWN,
            config: { count: 4, types: ['written'], answerWith: 'term' },
            seed: 'a',
            testId: 'test_0123456789abcdef',
            answers: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`q${i + 1}`, 'x']))
          })
        },
        'cannot exceed 200 entries'
      ]
    ];

    for (const [call, expectedMessage] of cases) {
      const { fastify, worker: fromWorker } = await both(call);
      expect(fastify.status).toBe(400);
      expect(fromWorker).toEqual(fastify);
      expect(fastify.body.code).toBe('VALIDATION');
      expect(fastify.body.errors).toHaveLength(1);
      expect(fastify.body.errors[0].message).toContain(expectedMessage);
    }
  });

  it('stamps consistent security headers on Fastify and Worker responses without adding Vary to statics', async () => {
    const fastifyHealth = await app.inject({ method: 'GET', url: '/api/health' });
    const workerHealth = await worker.fetch(new Request(`${ORIGIN}/api/health`), env);
    const workerError = await worker.fetch(new Request(`${ORIGIN}/api/nope`), env);
    const workerStatic = await worker.fetch(new Request(`${ORIGIN}/`), env);

    for (const headers of [
      {
        nosniff: fastifyHealth.headers['x-content-type-options'],
        referrer: fastifyHealth.headers['referrer-policy'],
        frame: fastifyHealth.headers['x-frame-options'],
        csp: fastifyHealth.headers['content-security-policy']
      },
      {
        nosniff: workerHealth.headers.get('x-content-type-options'),
        referrer: workerHealth.headers.get('referrer-policy'),
        frame: workerHealth.headers.get('x-frame-options'),
        csp: workerHealth.headers.get('content-security-policy')
      },
      {
        nosniff: workerError.headers.get('x-content-type-options'),
        referrer: workerError.headers.get('referrer-policy'),
        frame: workerError.headers.get('x-frame-options'),
        csp: workerError.headers.get('content-security-policy')
      },
      {
        nosniff: workerStatic.headers.get('x-content-type-options'),
        referrer: workerStatic.headers.get('referrer-policy'),
        frame: workerStatic.headers.get('x-frame-options'),
        csp: workerStatic.headers.get('content-security-policy')
      }
    ]) {
      expect(headers.nosniff).toBe('nosniff');
      expect(headers.referrer).toBe('strict-origin-when-cross-origin');
      expect(headers.frame).toBe('DENY');
      expect(headers.csp).toContain("frame-ancestors 'none'");
    }
    expect(workerStatic.headers.get('vary')).toBeNull();
  });
});

describe('Worker static fallback policy', () => {
  const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

  function staticEnv(): Env {
    return {
      ASSETS: {
        fetch: async (request) => {
          const path = new URL(request.url).pathname;
          const shell = () =>
            new Response(request.method === 'HEAD' ? null : '<!doctype html><title>worker shell</title>', {
              headers: { 'content-type': 'text/html; charset=utf-8' }
            });
          if (path === '/app.js') {
            return new Response(request.method === 'HEAD' ? null : 'console.log(1)', {
              headers: { 'content-type': 'application/javascript' }
            });
          }
          if (path === '/forbidden') return new Response('forbidden', { status: 403 });
          // Emulate an SPA rewrite: every other path gets the shell, including
          // missing assets and non-navigational requests.
          return shell();
        }
      }
    };
  }

  async function get(path: string, headers: Record<string, string> = {}) {
    return worker.fetch(new Request(ORIGIN + path, { headers }), staticEnv());
  }

  it('serves the shell only to navigational HTML requests', async () => {
    const page = await get('/library', { accept: HTML_ACCEPT });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('worker shell');

    const head = await worker.fetch(
      new Request(`${ORIGIN}/library`, { method: 'HEAD', headers: { accept: HTML_ACCEPT } }),
      staticEnv()
    );
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');

    const xhtml = await get('/library', { accept: 'application/xhtml+xml' });
    expect(xhtml.status).toBe(200);

    for (const accept of ['*/*', 'application/json', 'text/html;q=0']) {
      const response = await get('/library', { accept });
      expect(response.status, accept).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(await response.text()).not.toContain('worker shell');
    }
  });

  it('never serves the shell for missing assets, even with an SPA rewrite', async () => {
    const paths = [
      '/missing-asset.js',
      '/missing-asset.JS',
      '/missing.css',
      '/missing.png',
      '/missing.json',
      '/nested/missing.js',
      '/assets/missing',
      '/.env'
    ];
    for (const path of paths) {
      const response = await get(path, { accept: HTML_ACCEPT });
      expect(response.status, path).toBe(404);
      expect(response.headers.get('content-type'), path).toContain('application/problem+json');
      expect(response.headers.get('cache-control'), path).toContain('no-store');
      const body = (await response.json()) as { code?: string };
      expect(body.code, path).toBe('NOT_FOUND');
    }
  });

  it('passes real assets and explicit HTML files through', async () => {
    const asset = await get('/app.js', { accept: '*/*' });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('javascript');
    expect(await asset.text()).toBe('console.log(1)');

    const page = await get('/privacy.html', { accept: '*/*' });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');

    const root = await get('/');
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('worker shell');
  });

  it('turns malformed or forbidden asset paths into 404', async () => {
    const paths = ['/%5c..%5cetc%5cpasswd', '//evil.example/library', '/%00', '/foo//bar', '/forbidden'];
    for (const path of paths) {
      const response = await get(path, { accept: HTML_ACCEPT });
      expect(response.status, path).toBe(404);
      expect(response.headers.get('cache-control'), path).toContain('no-store');
      expect(await response.text(), path).not.toContain('worker shell');
    }

    const head = await worker.fetch(
      new Request(`${ORIGIN}/missing-asset.js`, { method: 'HEAD', headers: { accept: HTML_ACCEPT } }),
      staticEnv()
    );
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
  });
});

describe('Worker request body limit', () => {
  /** A chunked JSON body with no truthful content-length, produced lazily chunk by chunk. */
  function chunkedJson(chunks: number, chunkBytes: number) {
    let produced = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced >= chunks) {
          controller.close();
          return;
        }
        produced += 1;
        controller.enqueue(new Uint8Array(chunkBytes).fill(120));
      },
      cancel() {
        cancelled = true;
      }
    });
    const request = new Request(`${ORIGIN}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      // Node's fetch requires this flag for a stream body; workerd ignores it.
      duplex: 'half'
    } as RequestInit);
    return { request, produced: () => produced, cancelled: () => cancelled };
  }

  it('refuses an over-limit chunked body without buffering it all', async () => {
    const chunkBytes = 64 * 1024;
    const chunks = Math.ceil((BODY_LIMIT_BYTES * 4) / chunkBytes);
    const { request, produced, cancelled } = chunkedJson(chunks, chunkBytes);
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(413);
    expect(((await response.json()) as { code?: string }).code).toBe('PAYLOAD_TOO_LARGE');
    // The stream was abandoned as soon as the limit was crossed, not read to
    // the end into memory first.
    expect(cancelled()).toBe(true);
    expect(produced()).toBeLessThan(chunks);
  });

  it('still reads a small chunked body', async () => {
    const payload = JSON.stringify({ sourceMarkdown: 'Entropy increases in an isolated system.', difficulty: 50 });
    const bytes = new TextEncoder().encode(payload);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 10));
        controller.enqueue(bytes.subarray(10));
        controller.close();
      }
    });
    const request = new Request(`${ORIGIN}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half'
    } as RequestInit);
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(200);
  });
});

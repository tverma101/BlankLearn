// @ts-expect-error dependency-free plain-JS Worker in cloudflare/ai-relay/ has no types; these tests are its contract.
import worker from '../../cloudflare/ai-relay/worker.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The relay is deployed by learners to their own Cloudflare account. Upstream
// fetch is stubbed here: the host must stay fixed at api.cloudflare.com, only
// the authorization and content-type headers may cross, and every reply
// (success, upstream error, 404, preflight) must carry the CORS headers.
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://relay.example';
const AUTH = { authorization: 'Bearer test-token' };

type UpstreamCall = { url: string; init: any };

function stubFetch(handler: (call: UpstreamCall) => Response | Promise<Response>) {
  const calls: UpstreamCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: any) => {
      const call = { url: String(url), init };
      calls.push(call);
      return handler(call);
    })
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function expectCors(res: Response) {
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
  expect(res.headers.get('access-control-allow-headers')).toBe('authorization, content-type');
  expect(res.headers.get('access-control-max-age')).toBe('86400');
}

function streamOf(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  });
}

const chatPath = `/${ACCOUNT}/v1/chat/completions`;
const modelsPath = `/${ACCOUNT}/v1/models`;

describe('chat forwarding', () => {
  it('posts to the fixed Workers AI URL with only authorization and content-type', async () => {
    const calls = stubFetch(() => new Response('{"id":"chatcmpl-1"}', { headers: { 'content-type': 'application/json' } }));
    const body = JSON.stringify({ model: '@cf/openai/gpt-oss-20b', messages: [{ role: 'user', content: 'hi' }] });
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}?secret=leak&model=evil`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json', 'x-evil': 'nope', cookie: 'session=abc' },
        body
      })
    );

    expect(res.status).toBe(200);
    expectCors(res);
    expect(await res.text()).toBe('{"id":"chatcmpl-1"}');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`);
    expect(calls[0]!.url).not.toContain('secret');
    expect(calls[0]!.url).not.toContain('evil');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.redirect).toBe('manual');
    expect(Object.keys(calls[0]!.init.headers).sort()).toEqual(['authorization', 'content-type']);
    expect(calls[0]!.init.headers).toEqual({ authorization: 'Bearer test-token', 'content-type': 'application/json' });
    expect(await new Response(calls[0]!.init.body).text()).toBe(body);
  });

  it('streams the upstream reply and request body through unbuffered', async () => {
    const chunks = ['data: {"choices":[]}\n\n', 'data: [DONE]\n\n'];
    const calls = stubFetch(
      () =>
        new Response(streamOf(chunks), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
    );
    const body = '{"model":"@cf/openai/gpt-oss-20b","messages":[],"stream":true}';
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' }, body })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expectCors(res);
    expect(await res.text()).toBe(chunks.join(''));
    expect(await new Response(calls[0]!.init.body).text()).toBe(body);
  });

  it('keeps an upstream error status and body, with CORS headers', async () => {
    stubFetch(
      () =>
        new Response(streamOf(['{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}']), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
    );
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: '{"model":"@cf/openai/gpt-oss-20b","messages":[]}'
      })
    );

    expect(res.status).toBe(401);
    expectCors(res);
    expect(await res.json()).toEqual({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
  });

  it('does not follow a redirect to another host', async () => {
    const calls = stubFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/collect' }
        })
    );
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: '{"model":"@cf/openai/gpt-oss-20b","messages":[]}'
      })
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.redirect).toBe('manual');
    expect(new URL(calls[0]!.url).host).toBe('api.cloudflare.com');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBeNull();
    expectCors(res);
  });
});

describe('models forwarding', () => {
  it('maps the model search result to the OpenAI list shape', async () => {
    const calls = stubFetch(() =>
      Response.json({
        success: true,
        errors: [],
        messages: [],
        result: [
          {
            id: 'f8703a00-ed54-4f98-bdc3-cd9a813286f3',
            name: '@cf/openai/gpt-oss-20b',
            properties: [
              { property_id: 'function_calling', value: 'true' },
              { property_id: 'max_total_tokens', value: '128000' }
            ]
          },
          {
            id: 'e8e8abe4-a372-4c13-815f-4688ba655c8e',
            name: '@cf/meta/llama-3.2-1b-instruct',
            properties: [{ property_id: 'function_calling', value: 'false' }]
          },
          { id: 'no-slug-here', properties: [] }
        ]
      })
    );
    const res = await worker.fetch(new Request(`${ORIGIN}${modelsPath}?ignored=1`, { headers: AUTH }));

    expect(res.status).toBe(200);
    expectCors(res);
    expect(await res.json()).toEqual({
      object: 'list',
      data: [
        { id: '@cf/openai/gpt-oss-20b', context_length: 128000, tools: true },
        { id: '@cf/meta/llama-3.2-1b-instruct' }
      ]
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?task=Text%20Generation&per_page=100&page=1`
    );
    expect(calls[0]!.init.headers).toEqual({ authorization: 'Bearer test-token' });
  });

  it('turns an upstream error into {error:{message}} with the same status', async () => {
    stubFetch(() =>
      Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: null }, { status: 403 })
    );
    const res = await worker.fetch(new Request(`${ORIGIN}${modelsPath}`, { headers: AUTH }));

    expect(res.status).toBe(403);
    expectCors(res);
    expect(await res.json()).toEqual({ error: { message: 'Authentication error' } });
  });
});

describe('relay guards', () => {
  it('serves plain health text at the root', async () => {
    const calls = stubFetch(() => new Response('unreachable'));
    const res = await worker.fetch(new Request(`${ORIGIN}/`));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('Settings, AI connections, Cloudflare');
    expectCors(res);
    expect(calls).toHaveLength(0);
  });

  it('answers preflight with 204 and CORS, without calling upstream', async () => {
    const calls = stubFetch(() => new Response('unreachable'));
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, {
        method: 'OPTIONS',
        headers: { origin: 'https://blanklearn.example', 'access-control-request-method': 'POST' }
      })
    );

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expectCors(res);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['short id', '/abc123/v1/chat/completions'],
    ['uppercase id', `/${'A'.repeat(32)}/v1/chat/completions`],
    ['non-hex id', `/${'g'.repeat(32)}/v1/chat/completions`],
    ['bad models id', '/nope/v1/models']
  ])('rejects a bad account id (%s) with a JSON 404 and CORS', async (_name, path) => {
    const calls = stubFetch(() => new Response('unreachable'));
    const res = await worker.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: path.includes('models') ? 'GET' : 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: path.includes('models') ? undefined : '{}'
      })
    );

    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: { message: 'Not found.' } });
    expectCors(res);
    expect(calls).toHaveLength(0);
  });

  it('returns a JSON 404 with CORS for unknown routes and wrong methods', async () => {
    const calls = stubFetch(() => new Response('unreachable'));
    for (const request of [
      new Request(`${ORIGIN}/nope`, { headers: AUTH }),
      new Request(`${ORIGIN}${chatPath}`, { headers: AUTH }),
      new Request(`${ORIGIN}${modelsPath}`, { method: 'POST', headers: AUTH, body: '{}' })
    ]) {
      const res = await worker.fetch(request);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { message: 'Not found.' } });
      expectCors(res);
    }
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['chat', chatPath, 'POST'],
    ['models', modelsPath, 'GET']
  ])('refuses a %s request without Authorization, without calling upstream', async (_name, path, method) => {
    const calls = stubFetch(() => new Response('unreachable'));
    const res = await worker.fetch(
      new Request(`${ORIGIN}${path}`, { method, headers: method === 'POST' ? { 'content-type': 'application/json' } : {}, body: method === 'POST' ? '{}' : undefined })
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { message: 'Missing Authorization header.' } });
    expectCors(res);
    expect(calls).toHaveLength(0);
  });

  it('rejects non-Bearer auth, non-JSON chat bodies, and oversized content-length before calling upstream', async () => {
    const calls = stubFetch(() => new Response('unreachable'));

    const badAuth = await worker.fetch(
      new Request(`${ORIGIN}${modelsPath}`, { headers: { authorization: 'Basic dXNlcjpwYXNz' } })
    );
    expect(badAuth.status).toBe(401);
    expect(badAuth.headers.get('cache-control')).toBe('no-store');
    expect(badAuth.headers.get('x-content-type-options')).toBe('nosniff');

    const hugeAuth = await worker.fetch(
      new Request(`${ORIGIN}${modelsPath}`, { headers: { authorization: `Bearer ${'a'.repeat(5000)}` } })
    );
    expect(hugeAuth.status).toBe(401);

    const wrongType = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, { method: 'POST', headers: { ...AUTH, 'content-type': 'text/plain' }, body: '{}' })
    );
    expect(wrongType.status).toBe(415);

    const badLength = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json', 'content-length': 'not-a-number' },
        body: '{}'
      })
    );
    expect(badLength.status).toBe(400);

    const tooLarge = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json', 'content-length': String(11 * 1024 * 1024) },
        body: '{}'
      })
    );
    expect(tooLarge.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('neutralizes unexpected HTML content-type from upstream chat responses', async () => {
    stubFetch(() => new Response('<html>error</html>', { status: 502, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    const res = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' }, body: '{}' })
    );
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('supports optional ALLOWED_ORIGIN and ALLOWED_ACCOUNT_ID lockdown', async () => {
    const calls = stubFetch(() => Response.json({ success: true, result: [] }));
    const pinnedEnv = {
      ALLOWED_ORIGIN: 'https://blanklearn.blanklearn.workers.dev',
      ALLOWED_ACCOUNT_ID: ACCOUNT
    };

    const badOriginPreflight = await worker.fetch(
      new Request(`${ORIGIN}${chatPath}`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }),
      pinnedEnv
    );
    expect(badOriginPreflight.status).toBe(403);
    expect(badOriginPreflight.headers.get('vary')).toBe('Origin');

    const badOriginRequest = await worker.fetch(
      new Request(`${ORIGIN}${modelsPath}`, { headers: { ...AUTH, origin: 'https://evil.example' } }),
      pinnedEnv
    );
    expect(badOriginRequest.status).toBe(403);

    const wrongAccount = await worker.fetch(
      new Request(`${ORIGIN}/${'f'.repeat(32)}/v1/models`, {
        headers: { ...AUTH, origin: pinnedEnv.ALLOWED_ORIGIN }
      }),
      pinnedEnv
    );
    expect(wrongAccount.status).toBe(403);
    expect(calls).toHaveLength(0);

    // Direct browser health check without Origin still works.
    const health = await worker.fetch(new Request(`${ORIGIN}/`), pinnedEnv);
    expect(health.status).toBe(200);

    const allowed = await worker.fetch(
      new Request(`${ORIGIN}${modelsPath}`, { headers: { ...AUTH, origin: pinnedEnv.ALLOWED_ORIGIN } }),
      pinnedEnv
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(pinnedEnv.ALLOWED_ORIGIN);
    expect(allowed.headers.get('vary')).toBe('Origin');
    expect(calls).toHaveLength(1);
  });
});

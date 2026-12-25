/**
 * Worker entry for Freebuff Sites and Cloudflare Workers: the same JSON API
 * as the Fastify server (one route table, routes.ts), with the built client
 * served from the ASSETS binding. No Node APIs, so it runs in workerd.
 */
import { ProblemError, problemFromUnknown } from './errors.js';
import {
  cacheControlForPath,
  isApiPath,
  isAssetLikePath,
  isExplicitHtmlPath,
  isHtmlContentType,
  isSpaFallbackRequest,
  rawPathname,
  SECURITY_HEADERS
} from './http-policy.js';
import { API_ROUTES, BODY_LIMIT_BYTES, jsonContentTypeProblem } from './routes.js';

export type Env = {
  /** The built client (dist/), injected by the platform. */
  ASSETS: { fetch(request: Request): Promise<Response> };
};

const JSON_HEADERS = {
  ...SECURITY_HEADERS,
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function problemResponse(error: ProblemError, instance: string, head = false): Response {
  return new Response(head ? null : JSON.stringify(error.toProblem(instance)), {
    status: error.status,
    headers: { ...JSON_HEADERS, 'content-type': 'application/problem+json; charset=utf-8' }
  });
}

/** Read a JSON body the way the Fastify server does: size-capped, and empty or broken JSON is a validation problem. */
async function readJsonBody(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > BODY_LIMIT_BYTES) {
    throw new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  // A chunked body can lie about (or omit) its length, so count bytes as
  // they arrive and abandon the stream past the cap instead of buffering
  // the whole request first.
  let bytes: Uint8Array;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > BODY_LIMIT_BYTES) {
        await reader.cancel();
        throw new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.');
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
  } else {
    bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > BODY_LIMIT_BYTES) {
      throw new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
  }
  const text = new TextDecoder().decode(bytes);
  if (text.trim() === '') {
    throw new ProblemError('VALIDATION', 'Request body must be valid JSON.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProblemError('VALIDATION', 'Request body must be valid JSON.');
  }
}

function notFound(request: Request, url: URL): Response {
  return problemResponse(
    new ProblemError('NOT_FOUND', `Route ${request.method} ${url.pathname}${url.search} was not found.`),
    url.pathname + url.search,
    request.method === 'HEAD'
  );
}

export async function handleApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const instance = url.pathname + url.search;
  try {
    // Fastify answers HEAD wherever a GET route exists (no body, GET
    // headers); match that here so health checks behave identically.
    const route = API_ROUTES.find(
      (r) =>
        r.path === url.pathname &&
        (r.method === request.method || (request.method === 'HEAD' && r.method === 'GET')),
    );
    if (!route) {
      throw new ProblemError('NOT_FOUND', `Route ${request.method} ${instance} was not found.`);
    }
    if (route.method === 'POST') {
      const detail = jsonContentTypeProblem(request.headers.get('content-type'));
      if (detail) {
        throw new ProblemError('UNSUPPORTED_MEDIA_TYPE', detail);
      }
    }
    const body = route.method === 'POST' ? await readJsonBody(request) : undefined;
    const json = JSON.stringify(await route.handle(body));
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { ...JSON_HEADERS, 'content-length': String(new TextEncoder().encode(json).byteLength) },
      });
    }
    return new Response(json, { status: 200, headers: JSON_HEADERS });
  } catch (error) {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      console.error(error);
    }
    return problemResponse(problem, instance, request.method === 'HEAD');
  }
}

/**
 * The ASSETS binding may have an SPA rewrite configured. Keep the same
 * document-only fallback contract as the Node server: an HTML reply for a
 * missing asset or a non-navigational request is a 404, not a page.
 */
function rejectHtmlFallback(request: Request, pathname: string, response: Response): boolean {
  if (!isHtmlContentType(response.headers.get('content-type'))) return false;
  if (pathname === '/' || isExplicitHtmlPath(pathname)) return false;
  return (
    isAssetLikePath(pathname) ||
    !isSpaFallbackRequest(request.method, pathname, request.headers.get('accept'))
  );
}

/** Re-stamp a served asset with the shared cache and security headers (see http-policy). */
function withPolicyHeaders(pathname: string, response: Response): Response {
  const headers = new Headers(response.headers);
  const cacheControl = cacheControlForPath(pathname);
  if (cacheControl) headers.set('cache-control', cacheControl);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  const body = response.status === 204 || response.status === 304 ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function serveAssets(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = rawPathname(request.url);
  const response = await env.ASSETS.fetch(request);
  if (
    response.status === 403 ||
    response.status === 404 ||
    rejectHtmlFallback(request, pathname, response)
  ) {
    await response.body?.cancel().catch(() => {});
    return notFound(request, url);
  }
  return withPolicyHeaders(pathname, response);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname)) {
      return handleApi(request);
    }
    return serveAssets(request, env);
  }
};

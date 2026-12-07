/**
 * Worker entry for Freebuff Sites and Cloudflare Workers: the same JSON API
 * as the Fastify server (one route table, routes.ts), with the built client
 * served from the ASSETS binding. No Node APIs, so it runs in workerd.
 */
import { ProblemError, problemFromUnknown } from './errors.js';
import { API_ROUTES, BODY_LIMIT_BYTES, isJsonMediaType } from './routes.js';

export type Env = {
  /** The built client (dist/), injected by the platform. */
  ASSETS: { fetch(request: Request): Promise<Response> };
};

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function problemResponse(error: ProblemError, instance: string): Response {
  return new Response(JSON.stringify(error.toProblem(instance)), {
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
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > BODY_LIMIT_BYTES) {
    throw new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.');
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

export async function handleApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const instance = url.pathname + url.search;
  try {
    if (request.method === 'POST' && !isJsonMediaType(request.headers.get('content-type'))) {
      throw new ProblemError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
    }
    const route = API_ROUTES.find((r) => r.path === url.pathname && r.method === request.method);
    if (!route) {
      throw new ProblemError('NOT_FOUND', `Route ${request.method} ${instance} was not found.`);
    }
    const body = route.method === 'POST' ? await readJsonBody(request) : undefined;
    return new Response(JSON.stringify(await route.handle(body)), { status: 200, headers: JSON_HEADERS });
  } catch (error) {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      console.error(error);
    }
    return problemResponse(problem, instance);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return handleApi(request);
    }
    return env.ASSETS.fetch(request);
  }
};

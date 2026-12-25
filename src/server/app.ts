import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProblemError, problemFromUnknown } from './errors.js';
import {
  cacheControlForPath,
  isSpaFallbackRequest,
  rawPathname,
  SECURITY_HEADERS
} from './http-policy.js';
import { API_ROUTES, BODY_LIMIT_BYTES, JSON_CONTENT_TYPE_PATTERN, jsonContentTypeProblem } from './routes.js';

export type RateLimitOptions = {
  /** Maximum POST API requests per IP per window. */
  max: number;
  /** Window duration in milliseconds. */
  windowMs: number;
};

export type BuildServerOptions = {
  logger?: boolean;
  /** Static client root. Tests can point this at a fixture; production uses dist/. */
  clientDist?: string;
  /** Per-IP rate limit for POST API routes; pass `false` to disable. */
  rateLimit?: RateLimitOptions | false;
};

const DEFAULT_RATE_LIMIT: RateLimitOptions = { max: 240, windowMs: 60_000 };
const MAX_RATE_LIMIT_BUCKETS = 10_000;

/** Bounded fixed-window per-IP limiter: protects self-hosted servers from API floods without unbounded memory growth. */
function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return function check(key: string): number | null {
    const now = Date.now();
    const existing = buckets.get(key);
    if (existing && existing.resetAt > now) {
      if (existing.count >= options.max) {
        return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      }
      existing.count += 1;
      return null;
    }
    if (existing) buckets.delete(key);
    if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      for (const [k, entry] of buckets) {
        if (entry.resetAt <= now) buckets.delete(k);
        // Constant windowMs + delete-before-set keeps buckets ordered by resetAt.
        else break;
        if (buckets.size < MAX_RATE_LIMIT_BUCKETS) break;
      }
      if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
    }
    buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    return null;
  };
}

/** Reject a JSON route's non-JSON or non-UTF-8 body before parsing it. */
async function requireJsonBody(request: FastifyRequest): Promise<void> {
  const detail = jsonContentTypeProblem(request.headers['content-type']);
  if (detail) {
    throw new ProblemError('UNSUPPORTED_MEDIA_TYPE', detail);
  }
}

function sendProblem(
  reply: FastifyReply,
  error: ProblemError,
  request: FastifyRequest
): FastifyReply {
  return reply
    .code(error.status)
    .header('cache-control', 'no-store')
    .type('application/problem+json')
    .send(error.toProblem(request.url));
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: BODY_LIMIT_BYTES,
    // Short timeouts limit slow-header and slow-body socket exhaustion.
    requestTimeout: 15_000,
    keepAliveTimeout: 5_000,
    connectionTimeout: 10_000
  });
  app.server.headersTimeout = 10_000;

  // Fastify only registers application/json by default; parse the vendor JSON
  // media types that `jsonContentTypeProblem` accepts with the same rule.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser(JSON_CONTENT_TYPE_PATTERN, { parseAs: 'string' }, (request, body, done) => {
    parseJson(request, typeof body === 'string' ? body : body.toString('utf8'), done);
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    return payload;
  });

  // Handlers are inherited by encapsulated contexts created after this
  // point, so they must be set before the API scope below is registered.
  app.setErrorHandler((error, request, reply) => {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      request.log.error(error);
    }
    return sendProblem(reply, problem, request);
  });

  const rateLimitConfig = options.rateLimit === false ? null : (options.rateLimit ?? DEFAULT_RATE_LIMIT);
  const checkRateLimit = rateLimitConfig ? createRateLimiter(rateLimitConfig) : null;

  // Local development only: the Vite client on a localhost port. The API is
  // stateless and uses no credentials, so other local ports still work.
  // Scoped to the API routes: registered globally, the plugin's dynamic
  // origin stamping adds `Vary: Origin` to every static reply too, and a
  // precached copy of a built asset then fails to match the page's own
  // script requests (module scripts carry an Origin header the service
  // worker's install-time fetches do not), blanking the first offline
  // reopen. Same-origin statics need no CORS at all.
  await app.register(async (api) => {
    await api.register(cors, {
      origin: [/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/],
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Accept']
    });

    for (const route of API_ROUTES) {
      api.route({
        method: route.method,
        url: route.path,
        ...(route.method === 'POST'
          ? {
              onRequest: async (request, reply) => {
                if (checkRateLimit) {
                  const retryAfter = checkRateLimit(request.ip || 'unknown');
                  if (retryAfter !== null) {
                    reply.header('retry-after', String(retryAfter));
                    throw new ProblemError(
                      'TOO_MANY_REQUESTS',
                      'Too many requests. Please try again later.'
                    );
                  }
                }
                await requireJsonBody(request);
              }
            }
          : {}),
        handler: async (request) => route.handle(request.body)
      });
    }
  });

  const clientDist = options.clientDist ?? path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../dist'
  );
  const clientIndex = path.join(clientDist, 'index.html');
  const serveClient = fs.existsSync(clientIndex);
  if (serveClient) {
    await app.register(fastifyStatic, {
      root: clientDist,
      index: ['index.html'],
      setHeaders(reply, filePath) {
        // filePath is a filesystem path; cache policy keys off the URL path.
        const pathname = `/${path.relative(clientDist, filePath).split(path.sep).join('/')}`;
        const cacheControl = cacheControlForPath(pathname);
        if (cacheControl) reply.header('cache-control', cacheControl);
      }
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (
      serveClient &&
      isSpaFallbackRequest(request.method, rawPathname(request.url), request.headers.accept)
    ) {
      return reply.sendFile('index.html');
    }
    const problem = new ProblemError(
      'NOT_FOUND',
      `Route ${request.method} ${request.url} was not found.`
    );
    return sendProblem(reply, problem, request);
  });

  return app;
}

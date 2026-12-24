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
import { cacheControlForPath, isSpaFallbackRequest, rawPathname } from './http-policy.js';
import { API_ROUTES, BODY_LIMIT_BYTES, JSON_CONTENT_TYPE_PATTERN, jsonContentTypeProblem } from './routes.js';

export type BuildServerOptions = {
  logger?: boolean;
  /** Static client root. Tests can point this at a fixture; production uses dist/. */
  clientDist?: string;
};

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
    bodyLimit: BODY_LIMIT_BYTES
  });

  // Fastify only registers application/json by default; parse the vendor JSON
  // media types that `jsonContentTypeProblem` accepts with the same rule.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser(JSON_CONTENT_TYPE_PATTERN, { parseAs: 'string' }, (request, body, done) => {
    parseJson(request, typeof body === 'string' ? body : body.toString('utf8'), done);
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
        ...(route.method === 'POST' ? { onRequest: requireJsonBody } : {}),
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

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
import { isSpaFallbackRequest, rawPathname } from './http-policy.js';
import { API_ROUTES, BODY_LIMIT_BYTES, jsonContentTypeProblem } from './routes.js';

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

  // The Worker accepts any JSON media type, including vendor "+json" types;
  // Fastify's built-in parser only handles application/json and would 415
  // the rest. Parse those here with the same limit and error codes the
  // problem mapping already understands.
  app.addContentTypeParser(/^application\/.+\+json$/i, (_request, payload, done) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (code: string, message: string) => {
      if (settled) return;
      settled = true;
      done(Object.assign(new Error(message), { code }));
    };
    payload.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > BODY_LIMIT_BYTES) {
        fail('FST_ERR_CTP_BODY_TOO_LARGE', 'Request body too large');
        payload.destroy();
        return;
      }
      chunks.push(chunk);
    });
    payload.on('end', () => {
      if (settled) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        fail('FST_ERR_CTP_EMPTY_JSON_BODY', 'Request body must be valid JSON.');
        return;
      }
      try {
        const value = JSON.parse(text) as unknown;
        settled = true;
        done(null, value);
      } catch {
        fail('FST_ERR_CTP_INVALID_JSON_BODY', 'Request body must be valid JSON.');
      }
    });
    payload.on('error', (error) => {
      if (!settled) {
        settled = true;
        done(error);
      }
    });
  });

  // Local development only: the Vite client on a localhost port. The API is
  // stateless and uses no credentials, so other local ports still work.
  await app.register(cors, {
    origin: [/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/],
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept']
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
      index: ['index.html']
    });
  }

  app.setErrorHandler((error, request, reply) => {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      request.log.error(error);
    }
    return sendProblem(reply, problem, request);
  });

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

  for (const route of API_ROUTES) {
    app.route({
      method: route.method,
      url: route.path,
      ...(route.method === 'POST' ? { onRequest: requireJsonBody } : {}),
      handler: async (request) => route.handle(request.body)
    });
  }

  return app;
}

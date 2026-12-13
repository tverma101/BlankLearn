/**
 * Offline API handler: zod the server route table (src/server/routes.ts) in
 * the browser so generation and grading keep working with no connection.
 *
 * This module runs only inside the dedicated offline Web Worker. It reuses
 * the one server route table, so validation, problem shapes and the
 * answer-exposure rules (SEC-1 in docs/SECURITY_MODEL.md) have a single
 * owner: generate/test/learn replies are stripped of answer keys by the
 * same `publicGenerateResponse` and study builders the server uses, and
 * grading replays generation here, inside the worker boundary. Answer keys
 * computed here never cross to the page except in grading results, exactly
 * as over HTTP. Nothing is stored anywhere by this handler.
 */
import { ProblemError, problemFromUnknown } from '../../server/errors.js';
import { API_ROUTES, BODY_LIMIT_BYTES } from '../../server/routes.js';

export type OfflineReply = { status: number; body: unknown };

const problemReply = (error: ProblemError, instance: string): OfflineReply => ({
  status: error.status,
  body: error.toProblem(instance)
});

/**
 * Handle one API request the way the HTTP servers do, minus the transport:
 * find the route, let its handler validate and answer, and map failures to
 * the same problem body. `body` is the already-parsed JSON value (undefined
 * for GET), structured-cloned from the page.
 *
 * Transport parity with the Worker/Fastify handlers:
 * - HEAD answers wherever a GET route exists (the body rides along here;
 *   the structured-clone transport has no body-stripping step, and no
 *   caller sends HEAD today — this keeps the status contract identical).
 * - A POST whose body never arrived (`undefined`) is the same "must be
 *   valid JSON" problem the HTTP handlers produce for an empty/broken body,
 *   not a schema validation failure.
 * - A POST body over the shared byte cap is 413 before validation, as the
 *   HTTP body parsers enforce it. The byte count is of the re-serialized
 *   JSON, which approximates the raw request size.
 */
export async function handleOfflineApi(
  method: string,
  path: string,
  body: unknown
): Promise<OfflineReply> {
  const queryAt = path.indexOf('?');
  const pathname = queryAt >= 0 ? path.slice(0, queryAt) : path;
  const instance = path;
  try {
    const route = API_ROUTES.find(
      (r) =>
        r.path === pathname &&
        (r.method === method || (method === 'HEAD' && r.method === 'GET'))
    );
    if (!route) {
      return problemReply(
        new ProblemError('NOT_FOUND', `Route ${method} ${instance} was not found.`),
        instance
      );
    }
    if (route.method === 'POST') {
      if (body === undefined) {
        return problemReply(
          new ProblemError('VALIDATION', 'Request body must be valid JSON.'),
          instance
        );
      }
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(body);
      } catch {
        return problemReply(
          new ProblemError('VALIDATION', 'Request body must be valid JSON.'),
          instance
        );
      }
      if (serialized !== undefined && new TextEncoder().encode(serialized).byteLength > BODY_LIMIT_BYTES) {
        return problemReply(
          new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.'),
          instance
        );
      }
    }
    return { status: 200, body: await route.handle(body) };
  } catch (error) {
    return problemReply(problemFromUnknown(error), instance);
  }
}

/**
 * Dedicated offline worker entry. The page sends { id, method, path, body }
 * and gets { id, status, body } back: the same status and JSON the HTTP API
 * would return. The worker is stateless, stores nothing, and only ever sees
 * what the page could already send the server (notes, config, seed and the
 * learner's own typed answers). Grading replays happen here, so internal
 * answer keys never leave this boundary except inside grading results,
 * matching the online contract.
 */
import { handleOfflineApi } from './handler.js';

type WorkerRequest = { id: number; method: string; path: string; body: unknown };

const workerSelf = self as unknown as {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
};

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'number' &&
    typeof record.method === 'string' &&
    typeof record.path === 'string'
  );
}

workerSelf.addEventListener('message', (event) => {
  if (!isWorkerRequest(event.data)) return;
  const { id, method, path, body } = event.data;
  void handleOfflineApi(method, path, body)
    .then((reply) => workerSelf.postMessage({ id, status: reply.status, body: reply.body }))
    .catch(() =>
      workerSelf.postMessage({
        id,
        status: 500,
        body: {
          type: 'https://blanklearn.local/problems/internal_error',
          title: 'Internal server error',
          status: 500,
          code: 'INTERNAL_ERROR',
          detail: 'An unexpected error occurred. Please try again later.'
        }
      })
    );
});

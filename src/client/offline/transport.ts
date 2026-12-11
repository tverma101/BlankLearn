/**
 * Page-side transport for the offline worker. One lazily created Worker
 * serves every offline request; messages are correlated by id. A request
 * rejects with an AbortError DOMException when its signal aborts (the
 * worker still finishes and its reply is discarded), and with a plain Error
 * when the worker cannot start or crashes, so callers can fall back to the
 * same friendly message the network path uses.
 */
import type { OfflineReply } from './handler';

export class OfflineTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineTransportError';
  }
}

type WorkerReply = { id: number; status: number; body: unknown };

type Pending = {
  resolve: (reply: OfflineReply) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function failAll(error: unknown): void {
  const stranded = [...pending.values()];
  pending.clear();
  for (const entry of stranded) {
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
    entry.reject(error);
  }
}

function ensureWorker(): Worker {
  if (worker) return worker;
  if (typeof Worker === 'undefined') {
    throw new OfflineTransportError('Web Workers are not available in this browser.');
  }
  let created: Worker;
  try {
    created = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    throw new OfflineTransportError('The offline worker could not start.');
  }
  created.onmessage = (event: MessageEvent<unknown>) => {
    const data = event.data as Partial<WorkerReply> | null;
    if (!data || typeof data.id !== 'number' || typeof data.status !== 'number') return;
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
    entry.resolve({ status: data.status, body: data.body });
  };
  created.onerror = () => {
    if (worker === created) worker = null;
    failAll(new OfflineTransportError('The offline worker stopped unexpectedly.'));
  };
  worker = created;
  return created;
}

/** Test hygiene: forget the shared worker so each test starts clean. */
export function resetOfflineWorkerForTests(): void {
  worker = null;
  pending.clear();
  nextId = 1;
}

/** True when this browser can run the offline worker at all. */
export function offlineWorkerAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

/** Send one API request to the offline worker and await its reply. */
export function requestViaOfflineWorker(
  path: string,
  method: string,
  body: unknown,
  signal?: AbortSignal
): Promise<OfflineReply> {
  if (signal?.aborted) return Promise.reject(abortError());
  let target: Worker;
  try {
    target = ensureWorker();
  } catch (error) {
    return Promise.reject(error);
  }
  const id = nextId;
  nextId += 1;
  return new Promise<OfflineReply>((resolve, reject) => {
    const entry: Pending = { resolve, reject, signal };
    if (signal) {
      entry.onAbort = () => {
        if (pending.delete(id)) reject(abortError());
      };
      signal.addEventListener('abort', entry.onAbort, { once: true });
    }
    pending.set(id, entry);
    try {
      target.postMessage({ id, method, path, body });
    } catch {
      pending.delete(id);
      if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
      reject(new OfflineTransportError('The offline request could not be sent.'));
    }
  });
}

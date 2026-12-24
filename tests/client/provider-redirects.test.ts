import { createServer, type RequestListener } from 'node:http';
import { describe, expect, it } from 'vitest';
import { listModels, streamEvents, type ChatRequest } from '../../src/client/ai/providers';

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    })
  };
}

// Real fetch, against local origins. Merely checking the request URL would
// miss fetch's default redirect follow: a 307 preserves the prompt body, and
// a non-Authorization header such as x-goog-api-key may travel to a new host.
describe('AI provider redirects', () => {
  it('never forwards a custom server prompt to its redirect target', async () => {
    let received = 0;
    let contacted = 0;
    const target = await listen((_req, res) => {
      received += 1;
      res.end('redirect target');
    });
    const endpoint = await listen((req, res) => {
      contacted += 1;
      req.resume();
      res.writeHead(307, { Location: target.url });
      res.end();
    });
    try {
      const req: ChatRequest = {
        provider: 'custom', baseUrl: endpoint.url, model: 'test', apiKey: 'test-key',
        system: 'test system', messages: [{ role: 'user', content: 'synthetic prompt' }]
      };
      const events = streamEvents(req, undefined, fetch, async () => {});
      await expect(events.next()).rejects.toThrow();
      expect(contacted).toBeGreaterThan(0);
      expect(received).toBe(0);
    } finally {
      await endpoint.close();
      await target.close();
    }
  });

  it('keeps model catalogue API-key headers off the redirect target', async () => {
    let received = 0;
    let contacted = 0;
    const target = await listen((_req, res) => {
      received += 1;
      res.end(JSON.stringify({ models: [] }));
    });
    const endpoint = await listen((req, res) => {
      if (req.headers['x-goog-api-key'] === 'test-key') contacted += 1;
      res.writeHead(302, { Location: target.url });
      res.end();
    });
    try {
      // Replace only the fixed provider's network address with a test server;
      // the request method, key header, redirect policy and real fetch remain.
      const localFetch: typeof fetch = (_input, init) => fetch(endpoint.url, init);
      await expect(listModels('gemini', 'test-key', '', undefined, localFetch)).rejects.toThrow();
      expect(contacted).toBeGreaterThan(0);
      expect(received).toBe(0);
    } finally {
      await endpoint.close();
      await target.close();
    }
  });
});

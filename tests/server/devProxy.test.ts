import { createServer as createApiServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer, loadConfigFromFile, type ViteDevServer } from 'vite';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('expected a TCP address'));
        return;
      }
      resolve(address.port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe('dev API proxy', () => {
  it('forwards /api to the configured PORT instead of the default 4242', async () => {
    const api = createApiServer((request, response) => {
      if (request.url !== '/api/health') {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok', port: apiPort }));
    });
    const apiPort = await listen(api);
    const previousPort = process.env.PORT;
    let vite: ViteDevServer | undefined;

    try {
      process.env.PORT = String(apiPort);
      const loaded = await loadConfigFromFile(
        { command: 'serve', mode: 'development' },
        `${ROOT}/vite.config.ts`,
        ROOT,
        'silent',
      );
      if (!loaded) throw new Error('expected vite.config.ts to load');
      vite = await createViteServer({
        configFile: false,
        root: ROOT,
        logLevel: 'silent',
        plugins: loaded.config.plugins,
        server: {
          ...loaded.config.server,
          host: '127.0.0.1',
          port: 0,
        },
      });
      await vite.listen();
      const address = vite.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('expected Vite to listen on a TCP port');

      const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok', port: apiPort });
    } finally {
      await vite?.close();
      await close(api);
      if (previousPort === undefined) delete process.env.PORT;
      else process.env.PORT = previousPort;
    }
  });
});

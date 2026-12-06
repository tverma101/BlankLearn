import { buildServer } from './app.js';

function resolvePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') {
    return 4242;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(
      `Invalid PORT "${raw}". Expected an integer between 0 and 65535.`
    );
  }
  return port;
}

const port = resolvePort(process.env.PORT);
const host = process.env.HOST ?? '127.0.0.1';

try {
  const app = await buildServer({ logger: true });
  await app.listen({ port, host });
} catch (error) {
  console.error(error);
  process.exit(1);
}

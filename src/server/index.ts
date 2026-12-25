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

function resolveRateLimit(raw: string | undefined): { max: number; windowMs: number } | false | undefined {
  if (raw === undefined || raw === '') return undefined;
  const max = Number(raw);
  if (!Number.isInteger(max) || max < 0) {
    throw new Error(`Invalid RATE_LIMIT_MAX "${raw}". Expected a non-negative integer.`);
  }
  return max === 0 ? false : { max, windowMs: 60_000 };
}

const port = resolvePort(process.env.PORT);
const host = process.env.HOST ?? '127.0.0.1';
const rateLimit = resolveRateLimit(process.env.RATE_LIMIT_MAX);

try {
  const app = await buildServer({ logger: true, ...(rateLimit !== undefined ? { rateLimit } : {}) });
  await app.listen({ port, host });
} catch (error) {
  console.error(error);
  process.exit(1);
}

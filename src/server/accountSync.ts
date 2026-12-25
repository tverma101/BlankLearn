/**
 * Account sync: keeps one copy of a signed-in learner's library in D1 so their
 * other devices can fetch it. The browser does all the work (src/client/sync):
 * it packs items, merges, and retries. This side only stores what it is given,
 * and never replaces an item the sender had not seen the latest version of.
 *
 * The free plan gives a request 10 ms of CPU, so item values are never parsed
 * here: the push body goes to SQLite as text and comes back as text.
 *
 * AI keys are the exception to "only stores": they are sealed before they reach
 * the database, so a copy of it doesn't hold anyone's keys.
 */
import { EncryptJWT, jwtDecrypt } from 'jose';

/** The part of Cloudflare's D1 binding used here. */
export interface SyncStatement {
  bind(...values: unknown[]): SyncStatement;
}
export interface SyncDatabase {
  prepare(sql: string): SyncStatement;
  /** Runs the statements as one transaction. */
  batch(statements: SyncStatement[]): Promise<Array<{ results?: unknown[] }>>;
}

export const syncPath = '/api/sync';
export const MAX_ACCOUNT_BYTES = 25_000_000;
export const MAX_ITEM_CHARS = 1_400_000;
export const MAX_PUSH_CHARS = 1_500_000;
const MAX_KEYS_CHARS = 200_000;
/** A page of items stops at about this size, but always carries at least one. */
export const PAGE_BYTES = 700_000;
const MAX_PAGE_ITEMS = 500;
const MAX_DAILY_WRITES = 20_000;

type Reply = (body: string, status?: number) => Response;
type Account = { gen: string; seq: number; bytes: number; keys: number };

const failure = (reply: Reply, code: string, status: number) => reply(JSON.stringify({ error: code }), status);
const randomId = () => crypto.randomUUID().replaceAll('-', '');

/** The account's row in the sync tables: a hash, so the Google id itself is never stored. */
export async function syncAccountId(subject: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`blanklearn:google:${subject}`));
  return [...new Uint8Array(hash).subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const accountRow = (db: SyncDatabase, id: string) => db.prepare('SELECT gen, seq, bytes, ai_keys_v AS keys FROM accounts WHERE id = ?1').bind(id);

const PULL = `
WITH page AS (
  SELECT key, seq, size, SUM(size) OVER (ORDER BY seq, key) AS running, ROW_NUMBER() OVER (ORDER BY seq, key) AS n
  FROM (SELECT key, seq, size FROM items WHERE account = ?1 AND seq >= ?2 AND (seq > ?2 OR key > ?3) ORDER BY seq, key LIMIT ${MAX_PAGE_ITEMS + 1})
), kept AS (
  SELECT key, seq FROM page WHERE n = 1 OR (running <= ${PAGE_BYTES} AND n <= ${MAX_PAGE_ITEMS})
)
SELECT
  (SELECT COUNT(*) FROM page) > (SELECT COUNT(*) FROM kept) AS more,
  (SELECT json_group_array(json_array(key, seq, value)) FROM (
    SELECT items.key, items.seq, items.value FROM kept
    JOIN items ON items.account = ?1 AND items.key = kept.key
    ORDER BY kept.seq, kept.key
  )) AS items`;

const PULL_ONE = `
SELECT 0 AS more, json_group_array(json_array(key, seq, value)) AS items
FROM items WHERE account = ?1 AND key = ?2`;

async function pull(db: SyncDatabase, account: string, params: URLSearchParams, reply: Reply): Promise<Response> {
  const one = params.get('key');
  const seq = Number(params.get('seq') ?? 0);
  const after = params.get('after') ?? '';
  if (!Number.isSafeInteger(seq) || seq < 0 || after.length > 80 || (one !== null && one.length > 80)) return failure(reply, 'bad-request', 400);
  const [owner, page] = await db.batch([
    accountRow(db, account),
    one === null ? db.prepare(PULL).bind(account, seq, after) : db.prepare(PULL_ONE).bind(account, one)
  ]);
  const row = owner?.results?.[0] as Account | undefined;
  if (!row) return reply('{"gen":null}');
  const found = page?.results?.[0] as { more: number; items: string } | undefined;
  return reply(`{"gen":${JSON.stringify(row.gen)},"seq":${row.seq},"bytes":${row.bytes},"keys":${row.keys},"more":${found?.more ? 'true' : 'false'},"items":${found?.items ?? '[]'}}`);
}

async function open(db: SyncDatabase, account: string, reply: Reply): Promise<Response> {
  const [, owner] = await db.batch([
    db.prepare('INSERT INTO accounts (id, gen) VALUES (?1, ?2) ON CONFLICT (id) DO NOTHING').bind(account, randomId()),
    accountRow(db, account)
  ]);
  return reply(JSON.stringify(owner?.results?.[0]));
}

/** What a push may write: well-formed items whose stored version is the one the sender last saw. */
const INCOMING = `
incoming AS (
  SELECT key, value, LENGTH(CAST(COALESCE(value, '') AS BLOB)) + 100 AS size, COALESCE((SELECT size FROM items WHERE account = ?1 AND items.key = sent.key), 0) AS was
  FROM (SELECT json_extract(value, '$[0]') AS key, json_extract(value, '$[1]') AS base, json_extract(value, '$[2]') AS value FROM json_each(?2)) AS sent
  WHERE typeof(key) = 'text' AND LENGTH(key) <= 80 AND typeof(value) IN ('text', 'null') AND LENGTH(COALESCE(value, '')) <= ${MAX_ITEM_CHARS}
    AND base = COALESCE((SELECT seq FROM items WHERE account = ?1 AND items.key = sent.key), 0)
)`;

const CLAIM = `
WITH ${INCOMING}, change AS (SELECT COUNT(*) AS items, COALESCE(SUM(size - was), 0) AS bytes FROM incoming)
UPDATE accounts SET
  seq = seq + 1,
  bytes = accounts.bytes + change.bytes,
  push = ?3,
  writes = CASE WHEN day = ?5 THEN writes ELSE 0 END + change.items,
  day = ?5
FROM change
WHERE id = ?1 AND gen = ?4 AND change.items > 0
  AND (accounts.bytes + change.bytes <= ${MAX_ACCOUNT_BYTES} OR change.bytes <= 0)
  AND CASE WHEN day = ?5 THEN writes ELSE 0 END + change.items <= ${MAX_DAILY_WRITES}
RETURNING seq`;

const STORE = `
WITH ${INCOMING}
INSERT INTO items (account, key, seq, size, value)
SELECT ?1, key, (SELECT seq FROM accounts WHERE id = ?1), size, value FROM incoming
WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND push = ?3)
ON CONFLICT (account, key) DO UPDATE SET seq = excluded.seq, size = excluded.size, value = excluded.value
RETURNING key`;

async function push(request: Request, db: SyncDatabase, account: string, params: URLSearchParams, reply: Reply): Promise<Response> {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_PUSH_CHARS) return failure(reply, 'too-large', 413);
  const body = await request.text();
  if (body.length > MAX_PUSH_CHARS) return failure(reply, 'too-large', 413);
  if (!body.startsWith('[')) return failure(reply, 'bad-request', 400);
  const id = randomId();
  const day = Math.floor(Date.now() / 86_400_000);
  const [claimed, stored, owner] = await db.batch([
    db.prepare(CLAIM).bind(account, body, id, params.get('gen') ?? '', day),
    db.prepare(STORE).bind(account, body, id),
    accountRow(db, account)
  ]);
  const row = owner?.results?.[0] as Account | undefined;
  if (!row || row.gen !== params.get('gen')) return failure(reply, 'gone', 410);
  const seq = (claimed?.results?.[0] as { seq: number } | undefined)?.seq ?? null;
  const accepted = (stored?.results as Array<{ key: string }> | undefined ?? []).map(({ key }) => key);
  // Nothing claimed: every item was out of date, or the account is at a limit.
  // The browser pulls either way, and only then reports a full account.
  return reply(JSON.stringify({ seq, accepted, bytes: row.bytes }));
}

/** Made from the Worker's session key and the account, so what is sealed for one account opens for no other. */
async function sealingKey(secret: Uint8Array, account: string): Promise<Uint8Array> {
  const from = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'HKDF', false, ['deriveBits']);
  const info = new TextEncoder().encode(`blanklearn:ai-keys:${account}`);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info }, from, 256));
}

async function pullKeys(db: SyncDatabase, account: string, secret: Uint8Array, reply: Reply): Promise<Response> {
  const [found] = await db.batch([db.prepare('SELECT ai_keys AS sealed, ai_keys_v AS v FROM accounts WHERE id = ?1').bind(account)]);
  const row = found?.results?.[0] as { sealed: string | null; v: number } | undefined;
  if (!row) return failure(reply, 'gone', 410);
  let value: string | null = null;
  if (row.sealed !== null) {
    try {
      const { payload } = await jwtDecrypt(row.sealed, await sealingKey(secret, account));
      value = payload.keys as string;
    } catch {
      // The session key was changed since. A device that still has the keys sends them again.
    }
  }
  return reply(JSON.stringify({ v: row.v, value }));
}

const STORE_KEYS = `
UPDATE accounts SET
  ai_keys = ?2,
  ai_keys_v = ai_keys_v + 1,
  writes = CASE WHEN day = ?5 THEN writes ELSE 0 END + 1,
  day = ?5
WHERE id = ?1 AND gen = ?3 AND ai_keys_v = ?4 AND CASE WHEN day = ?5 THEN writes ELSE 0 END < ${MAX_DAILY_WRITES}
RETURNING ai_keys_v AS v`;

/** Like a push: refused (`v` is null) unless it was made from the version stored now. */
async function pushKeys(request: Request, db: SyncDatabase, account: string, secret: Uint8Array, params: URLSearchParams, reply: Reply): Promise<Response> {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_KEYS_CHARS) return failure(reply, 'too-large', 413);
  const body = await request.text();
  if (body.length > MAX_KEYS_CHARS) return failure(reply, 'too-large', 413);
  const base = Number(params.get('base') ?? NaN);
  if (!body.startsWith('{') || !Number.isSafeInteger(base)) return failure(reply, 'bad-request', 400);
  const sealed = await new EncryptJWT({ keys: body })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(await sealingKey(secret, account));
  const gen = params.get('gen') ?? '';
  const [stored, owner] = await db.batch([
    db.prepare(STORE_KEYS).bind(account, sealed, gen, base, Math.floor(Date.now() / 86_400_000)),
    accountRow(db, account)
  ]);
  if ((owner?.results?.[0] as Account | undefined)?.gen !== gen) return failure(reply, 'gone', 410);
  return reply(JSON.stringify({ v: (stored?.results?.[0] as { v: number } | undefined)?.v ?? null }));
}

async function remove(db: SyncDatabase, account: string, reply: Reply): Promise<Response> {
  await db.batch([
    db.prepare('DELETE FROM items WHERE account = ?1').bind(account),
    db.prepare('DELETE FROM accounts WHERE id = ?1').bind(account)
  ]);
  return reply('{"deleted":true}');
}

export const syncMethods: Readonly<Record<string, string>> = {
  [syncPath]: 'GET',
  [`${syncPath}/open`]: 'POST',
  [`${syncPath}/push`]: 'POST',
  [`${syncPath}/keys`]: 'GET',
  [`${syncPath}/keys/push`]: 'POST',
  [`${syncPath}/delete`]: 'POST'
};

/** One sync request for an account the caller has already checked the session of. `secret` seals AI keys. */
export async function handleSync(request: Request, url: URL, db: SyncDatabase, account: string, secret: Uint8Array, reply: Reply): Promise<Response> {
  // Another tab may have switched accounts since this page loaded: its notes
  // must not go into, or come out of, the account it isn't showing.
  if (request.headers.get('X-Sync-Account') !== account) return failure(reply, 'other-account', 409);
  try {
    if (url.pathname === syncPath) return await pull(db, account, url.searchParams, reply);
    if (url.pathname === `${syncPath}/open`) return await open(db, account, reply);
    if (url.pathname === `${syncPath}/push`) return await push(request, db, account, url.searchParams, reply);
    if (url.pathname === `${syncPath}/keys`) return await pullKeys(db, account, secret, reply);
    if (url.pathname === `${syncPath}/keys/push`) return await pushKeys(request, db, account, secret, url.searchParams, reply);
    return await remove(db, account, reply);
  } catch (error) {
    // Malformed JSON, a daily limit or a full database. No learner data in the log.
    console.error('sync failed', url.pathname, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return failure(reply, 'unavailable', 503);
  }
}

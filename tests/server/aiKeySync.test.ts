// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { handleSync } from '../../src/server/accountSync';
import { syncDatabase } from './syncDatabase';

const secret = new Uint8Array(32).fill(7);
const KEYS = '{"openai":{"type":"openai","key":"sk-ada"}}';

describe('AI keys in the account', () => {
  let db: ReturnType<typeof syncDatabase>;
  const ask = async (account: string, path: string, body?: string, using = secret) => {
    const url = new URL(`https://study.example/api/sync${path}`);
    const request = new Request(url, { method: body === undefined ? 'GET' : 'POST', body, headers: { 'X-Sync-Account': account } });
    const response = await handleSync(request, url, db, account, using, (text, status = 200) => new Response(text, { status }));
    return { status: response.status, ...(await response.json()) };
  };
  const opened = async (account: string) => (await ask(account, '/open', '')).gen as string;
  beforeEach(() => { db = syncDatabase(); });

  it('comes back as it was sent, and is never readable in the database', async () => {
    const gen = await opened('ada');
    expect(await ask('ada', '')).toMatchObject({ keys: 0 });
    expect(await ask('ada', `/keys/push?gen=${gen}&base=0`, KEYS)).toMatchObject({ status: 200, v: 1 });
    expect(await ask('ada', '')).toMatchObject({ keys: 1, items: [] });
    expect(await ask('ada', '/keys')).toMatchObject({ v: 1, value: KEYS });
    const row = db.sqlite.prepare('SELECT * FROM accounts').get() as { ai_keys: string };
    expect(row.ai_keys.length).toBeGreaterThan(50);
    expect(JSON.stringify(row) + Buffer.from(row.ai_keys.split('.')[3]!, 'base64url').toString('latin1')).not.toContain('sk-ada');
  });

  it('does not open for another account, or after the secret changed', async () => {
    const [ada] = [await opened('ada'), await opened('ben')];
    await ask('ada', `/keys/push?gen=${ada}&base=0`, KEYS);
    db.sqlite.exec("UPDATE accounts SET ai_keys = (SELECT ai_keys FROM accounts WHERE id = 'ada'), ai_keys_v = 1 WHERE id = 'ben'");
    expect(await ask('ben', '/keys')).toMatchObject({ status: 200, value: null });
    expect(await ask('ada', '/keys', undefined, new Uint8Array(32).fill(8))).toMatchObject({ status: 200, v: 1, value: null });
  });

  it('refuses a change made from an old version, a deleted copy or something that is no list of keys', async () => {
    const gen = await opened('ada');
    await ask('ada', `/keys/push?gen=${gen}&base=0`, KEYS);
    expect(await ask('ada', `/keys/push?gen=${gen}&base=0`, '{}')).toMatchObject({ status: 200, v: null });
    expect(await ask('ada', '/keys')).toMatchObject({ v: 1, value: KEYS });
    expect((await ask('ada', `/keys/push?gen=${gen}&base=1`, 'sk-ada')).status).toBe(400);
    expect((await ask('ada', `/keys/push?gen=${gen}&base=1`, `{"a":"${'x'.repeat(200_000)}"}`)).status).toBe(413);
    await ask('ada', '/delete', '');
    expect((await ask('ada', '/keys')).status).toBe(410);
    expect((await ask('ada', `/keys/push?gen=${gen}&base=1`, KEYS)).status).toBe(410);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM accounts').get()).toMatchObject({ n: 0 });
  });
});

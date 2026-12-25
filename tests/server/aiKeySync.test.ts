// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { handleSync } from '../../src/server/accountSync';
import { syncDatabase } from './syncDatabase';

const KEYS = '{"lock":"id","keys":"locked in the browser","passkeys":[]}';

describe('AI keys in the account', () => {
  let db: ReturnType<typeof syncDatabase>;
  const ask = async (account: string, path: string, body?: string) => {
    const url = new URL(`https://study.example/api/sync${path}`);
    const request = new Request(url, { method: body === undefined ? 'GET' : 'POST', body, headers: { 'X-Sync-Account': account } });
    const response = await handleSync(request, url, db, account, (text, status = 200) => new Response(text, { status }));
    return { status: response.status, ...(await response.json()) };
  };
  const opened = async (account: string) => (await ask(account, '/open', '')).gen as string;
  beforeEach(() => { db = syncDatabase(); });

  it('come back as they were sent, to that account only', async () => {
    const gen = await opened('ada');
    await opened('ben');
    expect(await ask('ada', '')).toMatchObject({ keys: 0 });
    expect(await ask('ada', `/keys/push?gen=${gen}&base=0`, KEYS)).toMatchObject({ status: 200, v: 1 });
    expect(await ask('ada', '')).toMatchObject({ keys: 1, items: [] });
    expect(await ask('ada', '/keys')).toEqual({ status: 200, v: 1, value: KEYS });
    expect(await ask('ben', '/keys')).toEqual({ status: 200, v: 0, value: null });
  });

  it('refuse a change made from an old version, a deleted copy, or anything too big', async () => {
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

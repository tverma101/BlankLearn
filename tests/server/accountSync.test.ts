// @vitest-environment node
import { EncryptJWT, base64url } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/server/googleAuthWorker';
import { MAX_ACCOUNT_BYTES, syncAccountId } from '../../src/server/accountSync';
import { syncDatabase } from './syncDatabase';

const origin = 'https://study.example';
const key = 'A'.repeat(43);
const epoch = 'e'.repeat(43);
const day = 24 * 60 * 60;

type Item = [key: string, base: number, value: string | null];

async function cookieFor(subject: string, claims: Record<string, unknown> = { sync: true }, age = 0, name = epoch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const session = await new EncryptJWT({ email: `${subject}@example.com`, epoch: name, ...claims })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer('blanklearn-google-sign-in').setAudience(origin).setSubject(subject)
    .setIssuedAt(now - age).setExpirationTime(now - age + 30 * day)
    .encrypt(base64url.decode(key));
  return `__Host-blanklearn-auth-epoch=${name}; __Host-blanklearn-session-${name}=${session}`;
}

describe('account sync API', () => {
  let db: ReturnType<typeof syncDatabase>;
  const env = () => ({
    ASSETS: { fetch: async () => new Response('app') },
    AUTH_ORIGIN: origin, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', AUTH_SESSION_KEY: key, DB: db
  });
  const device = async (subject: string) => {
    const cookie = await cookieFor(subject);
    const account = await syncAccountId(subject);
    const send = (path: string, init: RequestInit = {}, headers: Record<string, string> = {}) =>
      worker.fetch(new Request(origin + path, { ...init, headers: { Cookie: cookie, 'X-Sync-Account': account, Origin: origin, ...headers } }), env());
    const read = async (path: string, init?: RequestInit) => (await send(path, init)).json();
    return {
      send, account,
      open: () => read('/api/sync/open', { method: 'POST' }),
      pull: (seq = 0, after = '') => read(`/api/sync?seq=${seq}&after=${after}`),
      push: async (gen: string, items: Item[]) => {
        const response = await send(`/api/sync/push?gen=${gen}`, { method: 'POST', body: JSON.stringify(items) });
        return { status: response.status, ...(await response.json()) };
      }
    };
  };

  beforeEach(() => { db = syncDatabase(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('is limited per account, not with everyone signing in from the same network', async () => {
    const [ada, ben] = [await device('ada'), await device('ben')];
    const keys: string[] = [];
    const limit = (max: number) => ({ limit: async ({ key: who }: { key: string }) => ({ success: keys.push(who) > 0 && keys.filter((one) => one === who).length <= max }) });
    const limited = { ...env(), AUTH_RATE_LIMIT: limit(0), SYNC_RATE_LIMIT: limit(1) };
    const pull = async (subject: string, account: string) => (await worker.fetch(new Request(`${origin}/api/sync`, {
      headers: { Cookie: await cookieFor(subject), 'X-Sync-Account': account }
    }), limited)).status;
    expect([await pull('ada', ada.account), await pull('ada', ada.account), await pull('ben', ben.account)]).toEqual([200, 429, 200]);
    expect(keys[0]).toBe(`sync:${ada.account}`);
  });

  it('stores what one device sends and gives it to another', async () => {
    const laptop = await device('ada');
    const phone = await device('ada');
    expect(await laptop.pull()).toEqual({ gen: null });
    const { gen } = await laptop.open();
    expect(await phone.open()).toMatchObject({ gen, seq: 0 });
    expect(await laptop.push(gen, [['n:one', 0, 'A "quoted" café'], ['n:two', 0, 'B']])).toMatchObject({ status: 200, seq: 1, accepted: ['n:one', 'n:two'] });
    expect(await phone.pull()).toMatchObject({ gen, seq: 1, more: false, items: [['n:one', 1, 'A "quoted" café'], ['n:two', 1, 'B']] });
    expect(await phone.pull(1, 'n:one')).toMatchObject({ items: [['n:two', 1, 'B']] });
    expect(await phone.pull(1, 'n:two')).toMatchObject({ items: [], more: false });
  });

  it('refuses a change made from an old version instead of overwriting', async () => {
    const laptop = await device('ada');
    const { gen } = await laptop.open();
    await laptop.push(gen, [['n:one', 0, 'first']]);
    await laptop.push(gen, [['n:one', 1, 'second']]);
    // Made offline from version 1, along with a note nobody else has touched.
    expect(await laptop.push(gen, [['n:one', 1, 'stale'], ['n:new', 0, 'new']])).toMatchObject({ seq: 3, accepted: ['n:new'] });
    // A resend after a lost answer changes nothing.
    expect(await laptop.push(gen, [['n:new', 0, 'new']])).toMatchObject({ seq: null, accepted: [] });
    expect((await laptop.pull()).items).toEqual([['n:one', 2, 'second'], ['n:new', 3, 'new']]);
    // Deleting is a change too: an old version can't delete, and the deletion is passed on.
    expect((await laptop.push(gen, [['n:one', 1, null]])).accepted).toEqual([]);
    expect((await laptop.push(gen, [['n:one', 2, null]])).accepted).toEqual(['n:one']);
    expect((await laptop.pull(3, 'n:new')).items).toEqual([['n:one', 4, null]]);
  });

  it('keeps accounts apart', async () => {
    const ada = await device('ada');
    const bob = await device('bob');
    // A valid opaque generation may contain letters from a subject by chance.
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('945aadaf-df07-43bb-8f3d-b17788b96bf3');
    const { gen } = await ada.open();
    const other = await bob.open();
    expect(other.gen).not.toBe(gen);
    await ada.push(gen, [['n:one', 0, 'private']]);
    expect((await bob.pull()).items).toEqual([]);
    // A page still showing one account while the browser is signed in to another.
    expect((await bob.send('/api/sync', {}, { 'X-Sync-Account': ada.account })).status).toBe(409);
    expect((await bob.send(`/api/sync/push?gen=${gen}`, { method: 'POST', body: '[["n:x",0,"x"]]' }, { 'X-Sync-Account': ada.account })).status).toBe(409);
    expect((await bob.push(gen, [['n:x', 0, 'x']])).status).toBe(410);
    expect((await ada.pull()).items).toEqual([['n:one', 1, 'private']]);
    // Only hashed account IDs are stored, not raw subjects or email addresses.
    const rows = db.sqlite.prepare('SELECT * FROM accounts').all();
    expect(rows.map((row) => row.id).sort()).toEqual([ada.account, bob.account].sort());
    expect(JSON.stringify(rows)).not.toMatch(/"(?:ada|bob)"|example\.com/);
  });

  it('needs a session, this site as the sender, and the right method', async () => {
    const ada = await device('ada');
    expect((await ada.send('/api/sync', {}, { Cookie: '' })).status).toBe(401);
    expect((await ada.send('/api/sync/delete', { method: 'POST' }, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.send('/api/sync/delete')).status).toBe(405);
    expect((await ada.send('/api/sync/other')).status).toBe(404);
    expect((await ada.send('/api/syncing')).status).toBe(200);
    const without = { ...env(), DB: undefined };
    const request = (path: string, cookie: string) => new Request(origin + path, { headers: { Cookie: cookie, 'X-Sync-Account': ada.account } });
    const cookie = await cookieFor('ada');
    expect((await worker.fetch(request('/api/sync', cookie), without)).status).toBe(503);
    expect(await (await worker.fetch(request('/api/auth/session', cookie), without)).json()).toEqual({ signedIn: true, email: 'ada@example.com' });
  });

  it('splits a large library into pages and loses nothing between them', async () => {
    const ada = await device('ada');
    const { gen } = await ada.open();
    const big = 'x'.repeat(300_000);
    await ada.push(gen, [['m:a', 0, big], ['m:b', 0, big], ['m:c', 0, big]]);
    await ada.push(gen, [['m:huge', 0, 'y'.repeat(1_300_000)], ['n:z', 0, 'z']]);
    const seen: string[] = [];
    let at: [number, string] = [0, ''];
    let pages = 0;
    for (let more = true; more; pages += 1) {
      const page = await ada.pull(...at);
      seen.push(...page.items.map((item: [string]) => item[0]));
      const last = page.items.at(-1);
      at = [last[1], last[0]];
      more = page.more;
    }
    expect(seen).toEqual(['m:a', 'm:b', 'm:c', 'm:huge', 'n:z']);
    expect(pages).toBe(4);
    expect((await ada.send('/api/sync?key=m:b').then((r) => r.json())).items).toEqual([['m:b', 1, big]]);
  });

  it('stops at the space and daily limits, and still lets things be deleted', async () => {
    const ada = await device('ada');
    const { gen } = await ada.open();
    await ada.push(gen, [['n:one', 0, 'one']]);
    db.sqlite.prepare('UPDATE accounts SET bytes = ?').run(MAX_ACCOUNT_BYTES);
    expect(await ada.push(gen, [['n:two', 0, 'two']])).toMatchObject({ status: 200, seq: null, accepted: [] });
    expect((await ada.push(gen, [['n:one', 1, null]])).accepted).toEqual(['n:one']);
    expect((db.sqlite.prepare('SELECT bytes FROM accounts').get() as { bytes: number }).bytes).toBe(MAX_ACCOUNT_BYTES - 3);
    db.sqlite.prepare('UPDATE accounts SET bytes = 0, writes = 20000').run();
    expect((await ada.push(gen, [['n:two', 0, 'two']])).accepted).toEqual([]);
    db.sqlite.prepare('UPDATE accounts SET day = day - 1').run();
    expect((await ada.push(gen, [['n:two', 0, 'two']])).accepted).toEqual(['n:two']);
  });

  it('ignores malformed items and answers malformed requests', async () => {
    const ada = await device('ada');
    const { gen } = await ada.open();
    const odd = [['n:ok', 0, 'ok'], ['n:number', 0, 5], [7, 0, 'x'], ['k'.repeat(81), 0, 'x'], ['n:big', 0, 'x'.repeat(1_400_001)]];
    expect((await ada.push(gen, odd as Item[])).accepted).toEqual(['n:ok']);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const post = (body: string) => ada.send(`/api/sync/push?gen=${gen}`, { method: 'POST', body });
    expect((await post('[broken')).status).toBe(503);
    expect((await post('{}')).status).toBe(400);
    expect((await post(`["${'x'.repeat(1_500_000)}"]`)).status).toBe(413);
    expect((await ada.send('/api/sync?seq=-1')).status).toBe(400);
    expect((await ada.pull()).items).toEqual([['n:ok', 1, 'ok']]);
  });

  it('deletes the whole copy, and a device from before cannot put it back unasked', async () => {
    const ada = await device('ada');
    const bob = await device('bob');
    const { gen } = await ada.open();
    const { gen: bobs } = await bob.open();
    await ada.push(gen, [['n:one', 0, 'one']]);
    await bob.push(bobs, [['n:one', 0, 'bob']]);
    expect((await ada.send('/api/sync/delete', { method: 'POST' })).status).toBe(200);
    expect(await ada.pull()).toEqual({ gen: null });
    expect((await ada.push(gen, [['n:one', 0, 'one']])).status).toBe(410);
    expect((await ada.open()).gen).not.toBe(gen);
    expect((await ada.push(gen, [['n:one', 0, 'one']])).status).toBe(410);
    expect((await ada.pull()).items).toEqual([]);
    expect((await bob.pull()).items).toEqual([['n:one', 1, 'bob']]);
  });

  it('renews a session once a day without touching the sign-in marker', async () => {
    const check = async (cookie: string) => {
      const response = await worker.fetch(new Request(`${origin}/api/auth/session`, { headers: { Cookie: cookie } }), env());
      return { body: await response.json(), cookies: response.headers.getSetCookie() };
    };
    const fresh = await check(await cookieFor('ada'));
    expect(fresh.body).toEqual({ signedIn: true, email: 'ada@example.com', account: await syncAccountId('ada'), sync: true });
    expect(fresh.cookies).toEqual([]);
    const older = await check(await cookieFor('ada', { sync: true }, 2 * day));
    expect(older.cookies).toHaveLength(1);
    expect(older.cookies[0]).toMatch(new RegExp(`^__Host-blanklearn-session-${epoch}=.*Max-Age=${30 * day};`));
    const renewed = await check(`__Host-blanklearn-auth-epoch=${epoch}; ${older.cookies[0]!.split(';')[0]}`);
    expect(renewed.body).toEqual(fresh.body);
    expect(renewed.cookies).toEqual([]);
    // Signed in before sync existed: still signed in, but nobody asked them yet.
    expect((await check(await cookieFor('ada', {}))).body).toMatchObject({ signedIn: true, sync: false });
    expect((await check(await cookieFor('ada', {}, 31 * day))).body).toEqual({ signedIn: false });
  });
});

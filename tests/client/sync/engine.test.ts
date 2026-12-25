// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { base64url, EncryptJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../../src/server/googleAuthWorker';
import { syncDatabase } from '../../server/syncDatabase';

const origin = 'https://study.example';
const key = 'A'.repeat(43);
const NOTES = 'blanklearn:notes:v1';
const note = (id: string, body: string) => ({ id, title: id, body, folderId: null, createdAt: 1, updatedAt: 1, setId: null });

let db: ReturnType<typeof syncDatabase>;
let cookie = '';
let online = true;
let sent: string[] = [];

/** The browser's cookie for someone signed in with Google; empty when nobody is. */
async function signIn(who: string | null, sync = true): Promise<void> {
  const epoch = 'e'.repeat(43);
  const session = who && await new EncryptJWT({ email: `${who}@example.com`, epoch, sync })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuer('blanklearn-google-sign-in').setAudience(origin)
    .setSubject(who).setIssuedAt().setExpirationTime('1h').encrypt(base64url.decode(key));
  cookie = session ? `__Host-blanklearn-auth-epoch=${epoch}; __Host-blanklearn-session-${epoch}=${session}` : '';
}

/** The page as it opens, over the browser storage as it is, with its real storage, sync engine and Worker. */
async function openPage() {
  vi.resetModules();
  const storage = await import('../../../src/client/clientStorage');
  await storage.initClientStorage();
  const account = await import('../../../src/client/account');
  const engine = await import('../../../src/client/sync/engine');
  const page = {
    storage, account, engine,
    state: () => account.syncStatus().state,
    bodies: () => (JSON.parse(storage.clientStorage.getItem(NOTES) ?? '[]') as Array<{ body: string }>).map((row) => row.body).sort(),
    save: (...rows: unknown[]) => storage.clientStorage.setItem(NOTES, JSON.stringify(rows)),
    follow: async () => {
      const response = await (await fetch('/api/auth/session')).json();
      engine.follow(response.signedIn ? response : null);
      await engine.syncNow();
    }
  };
  pages.push(page);
  return page;
}
const pages: Array<{ engine: typeof import('../../../src/client/sync/engine'); storage: typeof import('../../../src/client/clientStorage') }> = [];
/** What the account holds, by reading it as a new browser would. */
const rowsKept = () => (db.sqlite.prepare("SELECT COUNT(*) AS n FROM items WHERE value IS NOT NULL").get() as { n: number }).n;

beforeEach(async () => {
  db = syncDatabase();
  online = true;
  sent = [];
  localStorage.clear();
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (!online) throw new TypeError('Failed to fetch');
    sent.push(path);
    // Built from parts: jsdom's abort signals are not the ones Request accepts.
    return worker.fetch(new Request(origin + path, { method: init.method, body: init.body, headers: { ...(init.headers as Record<string, string>), Cookie: cookie, Origin: origin } }), {
      ASSETS: { fetch: async () => new Response('app') },
      AUTH_ORIGIN: origin, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', AUTH_SESSION_KEY: key, DB: db
    });
  });
  await signIn('ada');
});
afterEach(async () => {
  for (const page of pages.splice(0)) {
    page.engine.follow(null);
    page.storage.clearAllClientStorageEntries();
    await page.storage.flushClientStorage();
  }
  vi.unstubAllGlobals();
});

describe('sync in a browser', () => {
  it('sends the library after signing in, and leaves it here after signing out', async () => {
    const page = await openPage();
    page.save(note('note0001', 'cells'));
    await page.follow();
    expect([page.state(), rowsKept()]).toEqual(['synced', 1]);
    page.engine.follow(null);
    sent = [];
    page.save(note('note0001', 'cells, signed out'));
    await page.storage.flushClientStorage();
    expect([page.state(), page.bodies(), sent]).toEqual(['off', ['cells, signed out'], []]);
  });

  it('never sends chats, settings or memory', async () => {
    const page = await openPage();
    page.save(note('note0001', 'cells'));
    for (const name of ['chat:v2', 'settings:v1', 'memory:v1', 'study-mixes:v1']) page.storage.clientStorage.setItem(`blanklearn:${name}`, '{"private":true}');
    await page.follow();
    expect([page.state(), rowsKept()]).toEqual(['synced', 1]);
  });

  it('waits through a lost connection, then catches up', async () => {
    const page = await openPage();
    await page.follow();
    online = false;
    page.save(note('note0001', 'on the train'));
    await page.engine.syncNow();
    expect([page.state(), await page.engine.leftToSync()]).toEqual(['offline', 1]);
    online = true;
    await page.engine.syncNow();
    expect([page.state(), rowsKept(), await page.engine.leftToSync()]).toEqual(['synced', 1, 0]);
  });

  it('turned off on this device, stays off after a reload until it is turned on', async () => {
    const page = await openPage();
    await page.follow();
    page.engine.turnOff();
    page.save(note('note0001', 'just here'));
    await page.storage.flushClientStorage();
    const again = await openPage();
    await again.follow();
    expect([again.state(), rowsKept()]).toEqual(['off', 0]);
    await again.engine.turnOn();
    expect([again.state(), rowsKept()]).toEqual(['synced', 1]);
  });

  it('stop during a pull does not upload edits afterward', async () => {
    const page = await openPage();
    await page.follow();
    page.save(note('note0001', 'keep this only here'));
    await page.storage.flushClientStorage();
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const original = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const response = await original(path, init);
      if (path.startsWith('/api/sync?seq=')) {
        entered();
        await paused;
      }
      return response;
    });
    const running = page.engine.syncNow();
    await started;
    page.engine.turnOff();
    release();
    await running;
    expect([page.state(), page.bodies(), rowsKept()]).toEqual(['off', ['keep this only here'], 0]);
  });

  it('does not apply an old account pull after switching accounts', async () => {
    const page = await openPage();
    await page.follow();
    const marker = JSON.parse(page.storage.clientStorage.getItem('blanklearn:sync:v1')!);
    const { pack } = await import('../../../src/client/sync/pack');
    const remoteNote = note('note0001', 'another device on old account');
    const pushed = await fetch(`/api/sync/push?gen=${marker.gen}`, {
      method: 'POST', headers: { 'X-Sync-Account': marker.account },
      body: JSON.stringify([['n:note0001', 0, pack(JSON.stringify(remoteNote), true)]])
    });
    expect(pushed.status).toBe(200);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const original = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const response = await original(path, init);
      if (path.startsWith('/api/sync?seq=')) {
        entered();
        await paused;
      }
      return response;
    });
    const running = page.engine.syncNow();
    await started;
    await signIn('ben');
    const next = await (await fetch('/api/auth/session')).json();
    page.engine.follow(next);
    release();
    await running;
    expect(page.bodies()).toEqual([]);
  });

  it('does not carry an explicit turn-on choice across account changes', async () => {
    await signIn('ada', false);
    const page = await openPage();
    await page.follow();
    page.save(note('note0001', 'keep local'));
    await page.storage.flushClientStorage();
    let release!: () => void;
    const pause = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const begin = new Promise<void>(resolve => { entered = resolve; });
    const original = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const response = await original(path, init);
      if (path.startsWith('/api/sync/open')) { entered(); await pause; }
      return response;
    });
    const running = page.engine.turnOn();
    await begin;
    await signIn('ben', false);
    const next = await (await fetch('/api/auth/session')).json();
    page.engine.follow(next);
    release();
    await running;
    await page.engine.syncNow();
    expect([page.state(), rowsKept(), page.bodies()]).toEqual(['off', 0, ['keep local']]);
  });

  it('keeps two accounts apart on one browser until the learner chooses', async () => {
    const page = await openPage();
    page.save(note('note0001', 'ada’s'));
    await page.follow();
    await signIn('ben');
    await page.follow();
    expect([page.state(), page.bodies()]).toEqual(['other', ['ada’s']]);
    // Not in ada's account yet: showing ben's library would lose it.
    page.save(note('note0001', 'ada’s'), note('note0002', 'new'));
    expect([await page.engine.showThisAccount(), page.bodies()]).toEqual([1, ['ada’s', 'new']]);
    page.save(note('note0001', 'ada’s'));
    expect([await page.engine.showThisAccount(), page.state(), page.bodies()]).toEqual([0, 'synced', []]);
    await signIn('ada');
    await page.follow();
    expect(page.state()).toBe('other');
    expect([await page.engine.showThisAccount(), page.bodies()]).toEqual([0, ['ada’s']]);
  });

  it('deletes the account’s copy, keeps the notes here, and does not put the copy back', async () => {
    const page = await openPage();
    page.save(note('note0001', 'cells'));
    await page.follow();
    expect(await page.engine.deleteAccountCopy()).toBe(true);
    await page.engine.syncNow();
    expect([page.state(), page.bodies(), rowsKept()]).toEqual(['off', ['cells'], 0]);
  });

  it('says so when the copy could not be deleted', async () => {
    const page = await openPage();
    page.save(note('note0001', 'cells'));
    await page.follow();
    online = false;
    expect(await page.engine.deleteAccountCopy()).toBe(false);
    expect(rowsKept()).toBe(1);
  });

  it('"Delete everything" clears this browser only, and an empty browser never empties the account', async () => {
    const page = await openPage();
    page.save(note('note0001', 'cells'));
    await page.follow();
    const { deleteAllData } = await import('../../../src/client/backup');
    await deleteAllData();
    await page.storage.flushClientStorage();
    await page.engine.syncNow();
    expect([page.state(), page.bodies(), rowsKept()]).toEqual(['off', [], 1]);
    await page.engine.turnOn();
    expect([page.state(), page.bodies()]).toEqual(['synced', ['cells']]);
  });
});

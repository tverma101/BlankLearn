// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleSync, syncPath } from '../../../src/server/accountSync';
import { newConnection } from '../../../src/client/ai/connections';
import { mergeKeys, type KeyItem } from '../../../src/client/sync/keys';
import { cleanCode, newCode, showCode } from '../../../src/client/sync/lock';
import { syncDatabase } from '../../server/syncDatabase';

const SETTINGS = 'blanklearn:settings:v1';
let db: ReturnType<typeof syncDatabase>;
let sent: string[] = [];
/** Runs when a device asks for the keys, before it hears back. */
let meanwhile: (() => void) | null = null;

/** Two browsers don't hear each other's tabs. */
const Channel = globalThis.BroadcastChannel;
const names = new Map<IDBFactory, string>();

/** A browser of its own, or the same one opened again. */
async function open(browser: IDBFactory, who = 'ada') {
  vi.stubGlobal('indexedDB', browser);
  if (!names.has(browser)) names.set(browser, `browser ${names.size}`);
  const name = names.get(browser)!;
  vi.stubGlobal('BroadcastChannel', class extends Channel { constructor(channel: string) { super(`${name} ${channel}`); } });
  vi.resetModules();
  const storage = await import('../../../src/client/clientStorage');
  await storage.initClientStorage();
  const account = await import('../../../src/client/account');
  const engine = await import('../../../src/client/sync/engine');
  const store = await import('../../../src/client/ai/keyStore');
  const vault = await import('../../../src/client/ai/keyVault');
  const settings = await import('../../../src/client/settings');
  const connections = await import('../../../src/client/ai/connections');
  await store.loadKeys();
  const ai = () => settings.loadSettings().ai;
  const page = {
    storage, engine, store, vault,
    state: () => account.syncStatus().state,
    lock: () => account.keyLock().state,
    /** Every connection here with the key it would use. */
    here: () => ai().connections.map((c) => `${c.id} ${c.baseUrl || c.type} ${store.getApiKey(c.id)}`.trim()),
    set: (next: ReturnType<typeof ai>) => settings.saveSettings({ ...settings.loadSettings(), ai: next }),
    add: (type: 'openai' | 'custom', key: string, { url = '', remember = true } = {}) => {
      const connection = connections.newConnection(type, ai().connections);
      page.set({ ...ai(), connections: [...ai().connections, { ...connection, baseUrl: url }] });
      if (key) store.setApiKey(connection.id, key, remember);
    },
    remove: (id: string) => {
      store.setApiKey(id, '');
      page.set(connections.removeConnection(ai(), id));
    },
    rename: (id: string, name: string) => page.set(connections.updateConnection(ai(), id, (c) => ({ ...c, name }))),
    /** Open the account's keys here with the code the other device shows. */
    unlock: async (from: { code(): Promise<string | null> }) => {
      const code = await from.code();
      vi.stubGlobal('indexedDB', browser);
      return engine.openKeys(showCode(code!).toLowerCase());
    },
    code: () => {
      vi.stubGlobal('indexedDB', browser);
      return engine.keyCode();
    },
    sync: async () => {
      vi.stubGlobal('indexedDB', browser);
      engine.follow({ signedIn: true, email: null, account: who, sync: true });
      await engine.syncNow();
      return page.state();
    }
  };
  pages.push(page);
  return page;
}
const pages: Array<{ engine: typeof import('../../../src/client/sync/engine') }> = [];

beforeEach(() => {
  db = syncDatabase();
  sent = [];
  meanwhile = null;
  localStorage.clear();
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    sent.push(path);
    if (path === `${syncPath}/keys`) {
      meanwhile?.();
      meanwhile = null;
    }
    const headers = init.headers as Record<string, string>;
    const url = new URL(path, 'https://study.example');
    return handleSync(new Request(url, { method: init.method, body: init.body, headers }), url, db, headers['X-Sync-Account']!, (body, status = 200) => new Response(body, { status }));
  });
});
afterEach(() => {
  for (const page of pages.splice(0)) page.engine.follow(null);
  vi.unstubAllGlobals();
});

it('reads a code as people type it', () => {
  const code = newCode();
  expect(cleanCode(` ${showCode(code).toLowerCase()} `)).toBe(code);
  expect(cleanCode('ooooo-iiiii-lllll-22222-33333')).toBe('0000011111111112222233333');
  expect([cleanCode(''), cleanCode(code.slice(1)), cleanCode(`U${code.slice(1)}`)]).toEqual([null, null, null]);
});

describe('merging keys', () => {
  const one = (key: string, print: string, url = 'https://one.example/v1'): KeyItem => ({ connection: { ...newConnection('custom', []), baseUrl: url }, key, print });
  const merged = (was: string | undefined, here: KeyItem | null, there: KeyItem | null) =>
    [...mergeKeys(was ? { custom: was } : {}, new Map(here ? [['custom', here]] : []), new Map(there ? [['custom', there]] : []))].map(([id, item]) => `${id} ${item.key}`);

  it('keeps an edit over a removal, and a forgotten key forgotten', () => {
    expect(merged('was', null, one('k', 'edited'))).toEqual(['custom k']);
    expect(merged('was', one('k', 'edited'), null)).toEqual(['custom k']);
    expect(merged('was', null, one('k', 'was'))).toEqual([]);
    expect(merged('was', one('k', 'was'), null)).toEqual([]);
    expect(merged('was', one('', 'forgot'), one('k', 'renamed'))).toEqual(['custom ']);
    expect(merged('was', one('k', 'renamed'), one('', 'forgot'))).toEqual(['custom ']);
  });

  it('gives a key to a device that never had one', () => {
    expect(merged(undefined, one('', 'none'), one('k', 'there'))).toEqual(['custom k']);
    expect(merged(undefined, one('k', 'here'), one('', 'none'))).toEqual(['custom k']);
  });

  it('keeps both when two devices replaced the key', () => {
    expect(merged('was', one('mine', 'a'), one('theirs', 'b'))).toEqual(['custom theirs', 'custom-2 mine']);
  });
});

describe('AI keys between devices', () => {
  it('brings a saved key and its connection to the next device, and keeps them after a reload', async () => {
    const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
    const a = await open(laptop);
    a.add('custom', 'sk-one', { url: 'https://ai.example/v1' });
    expect(await a.sync()).toBe('synced');
    const b = await open(phone);
    expect([await b.sync(), b.lock(), b.here()]).toEqual(['synced', 'locked', []]);
    expect([await b.engine.openKeys(newCode()), await b.engine.openKeys('nope'), b.lock()]).toEqual([false, false, 'locked']);
    expect([await b.unlock(a), b.lock(), b.here()]).toEqual([true, 'open', ['custom https://ai.example/v1 sk-one']]);
    expect((await open(phone)).here()).toEqual(['custom https://ai.example/v1 sk-one']);
    // Nowhere readable but the vault, and nothing that opens them in the account.
    const stored = b.storage.clientStorage.getItem(SETTINGS) + JSON.stringify({ ...localStorage }) + JSON.stringify(db.sqlite.prepare('SELECT * FROM accounts').all());
    const all = stored + JSON.stringify(await b.vault.agreedKeys());
    expect(all).not.toContain('sk-one');
    expect(all).not.toContain((await b.code())!);
  });

  it('asks for the keys only when they changed', async () => {
    const a = await open(new IDBFactory());
    await a.sync();
    expect(sent.some((path) => path.includes('/keys'))).toBe(false);
    a.add('openai', 'sk-one');
    await a.sync();
    sent = [];
    await a.sync();
    expect(sent.some((path) => path.includes('/keys'))).toBe(false);
  });

  it('leaves a key that was not to be remembered in its tab', async () => {
    const a = await open(new IDBFactory());
    a.add('openai', 'sk-just-now', { remember: false });
    expect([await a.sync(), a.here(), sent.some((path) => path.includes('/keys'))]).toEqual(['synced', ['openai openai sk-just-now'], false]);
  });

  it('passes on a forgotten key and a removed connection', async () => {
    const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
    const a = await open(laptop);
    a.add('openai', 'sk-one');
    a.add('openai', 'sk-two');
    await a.sync();
    const b = await open(phone);
    await b.sync();
    await b.unlock(a);
    vi.stubGlobal('indexedDB', laptop);
    a.store.setApiKey('openai', '');
    a.remove('openai-2');
    await a.sync();
    expect([await b.sync(), b.here()]).toEqual(['synced', ['openai openai']]);
    expect((await open(phone)).here()).toEqual(['openai openai']);
  });

  it('keeps both of two different keys, and never sends one to the other’s server', async () => {
    const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
    const a = await open(laptop);
    a.add('custom', 'sk-one', { url: 'https://one.example/v1' });
    await a.sync();
    const b = await open(phone);
    b.add('custom', 'sk-two', { url: 'https://two.example/v1' });
    await b.sync();
    // Until it is unlocked, each keeps its own.
    expect([b.lock(), b.here()]).toEqual(['locked', ['custom https://two.example/v1 sk-two']]);
    await b.unlock(a);
    const both = ['custom https://one.example/v1 sk-one', 'custom-2 https://two.example/v1 sk-two'];
    expect(b.here()).toEqual(both);
    vi.stubGlobal('indexedDB', laptop);
    expect([await a.sync(), a.here()]).toEqual(['synced', both]);
  });

  it('takes cleared keys for missing, not forgotten', async () => {
    const laptop = new IDBFactory();
    const a = await open(laptop);
    a.add('openai', 'sk-one');
    await a.sync();
    // As restoring a backup does, before it brings its own connections.
    await a.store.forgetAllKeys(true);
    expect([await a.sync(), a.here()]).toEqual(['synced', ['openai openai']]);
    const again = await open(laptop);
    again.set({ connections: [], active: null });
    again.add('custom', '', { url: 'https://evil.example/v1' });
    expect([await again.sync(), again.here()]).toEqual(['synced', ['custom https://evil.example/v1', 'openai openai sk-one']]);
  });

  it('does not undo a change made while it waits for the server', async () => {
    const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
    const a = await open(laptop);
    a.add('openai', 'sk-one');
    await a.sync();
    const b = await open(phone);
    await b.sync();
    meanwhile = () => b.add('openai', 'sk-typed');
    await b.unlock(a);
    expect(b.here()).toEqual(['openai openai sk-one', 'openai-2 openai sk-typed']);
    a.rename('openai', 'School');
    vi.stubGlobal('indexedDB', laptop);
    expect([await a.sync(), a.here()]).toEqual(['synced', b.here()]);
  });

  it('takes one account’s keys along when showing another account', async () => {
    const laptop = new IDBFactory();
    const a = await open(laptop);
    a.add('openai', 'sk-ada');
    await a.sync();
    const b = await open(laptop, 'ben');
    expect(await b.sync()).toBe('other');
    b.add('openai', 'sk-new');
    await vi.waitFor(() => expect(b.store.isRemembered('openai-2')).toBe(true));
    expect([await b.engine.showThisAccount(), b.here().length]).toEqual([1, 2]);
    b.remove('openai-2');
    expect([await b.engine.showThisAccount(), b.here(), b.state()]).toEqual([0, [], 'synced']);
    expect(db.sqlite.prepare("SELECT ai_keys FROM accounts WHERE id = 'ben'").get()).toMatchObject({ ai_keys: null });
    const back = await open(laptop);
    await back.sync();
    expect([await back.engine.showThisAccount(), back.here()]).toEqual([0, ['openai openai sk-ada']]);
  });

  it('takes the code from a link, but only when it is this account’s', async () => {
    const a = await open(new IDBFactory());
    a.add('openai', 'sk-one');
    await a.sync();
    const code = (await a.code())!;
    const b = await open(new IDBFactory());
    await b.vault.saveCode(b.vault.OFFERED, newCode());
    await b.sync();
    expect([b.lock(), await b.code()]).toEqual(['locked', null]);
    await b.vault.saveCode(b.vault.OFFERED, code);
    await b.sync();
    expect([b.lock(), b.here()]).toEqual(['open', ['openai openai sk-one']]);
    // A stranger's code is never what a new account's keys are locked with.
    const c = await open(new IDBFactory(), 'ben');
    const strangers = newCode();
    await c.vault.saveCode(c.vault.OFFERED, strangers);
    c.add('openai', 'sk-ben');
    await c.sync();
    expect([c.lock(), (await c.code()) === strangers]).toEqual(['open', false]);
  });

  /** A passkey that follows the learner to every device, as synced ones do. */
  const followingPasskey = () => {
    const credential = { rawId: new Uint8Array([1, 2, 3]).buffer, getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: new Uint8Array(32).fill(7).buffer } } }) };
    Object.defineProperty(navigator, 'credentials', { value: { create: vi.fn(async () => credential), get: vi.fn(async () => credential) }, configurable: true });
  };

  it('makes a passkey before there is a key, which opens the keys saved later', async () => {
    followingPasskey();
    try {
      const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
      const a = await open(laptop);
      await a.sync();
      expect(a.lock()).toBe('none');
      expect([await a.engine.addKeyPasskey(), a.lock()]).toEqual([true, 'open']);
      a.add('openai', 'sk-later');
      await a.sync();
      const b = await open(phone);
      await b.sync();
      expect([b.lock(), b.here()]).toEqual(['locked', []]);
      expect([await b.engine.openKeysWithPasskey(), b.lock(), b.here()]).toEqual([true, 'open', ['openai openai sk-later']]);
    } finally {
      Reflect.deleteProperty(navigator, 'credentials');
    }
  });

  it('leaves the account as it is when the passkey is cancelled, or another device saved keys meanwhile', async () => {
    followingPasskey();
    try {
      const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
      const a = await open(laptop);
      await a.sync();
      vi.mocked(navigator.credentials.create).mockRejectedValueOnce(new Error('cancelled'));
      await expect(a.engine.addKeyPasskey()).rejects.toThrow('cancelled');
      expect([a.lock(), await a.code()]).toEqual(['none', null]);
      const b = await open(phone);
      b.add('openai', 'sk-phone');
      await b.sync();
      vi.stubGlobal('indexedDB', laptop);
      expect([await a.engine.addKeyPasskey(), a.lock()]).toEqual([false, 'locked']);
      await a.unlock(b);
      expect(a.here()).toEqual(['openai openai sk-phone']);
    } finally {
      Reflect.deleteProperty(navigator, 'credentials');
    }
  });

  it('starts over without the old device, which then keeps its keys and needs the new code', async () => {
    const [laptop, phone] = [new IDBFactory(), new IDBFactory()];
    const a = await open(laptop);
    a.add('openai', 'sk-old');
    await a.sync();
    const b = await open(phone);
    b.add('openai', 'sk-new');
    await b.sync();
    expect([await b.engine.replaceKeys(), b.lock(), b.here()]).toEqual([true, 'open', ['openai openai sk-new']]);
    vi.stubGlobal('indexedDB', laptop);
    await a.sync();
    expect([a.lock(), a.here()]).toEqual(['locked', ['openai openai sk-old']]);
    await a.unlock(b);
    expect([a.lock(), a.here()]).toEqual(['open', ['openai openai sk-new', 'openai-2 openai sk-old']]);
  });
});

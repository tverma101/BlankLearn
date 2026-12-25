import { handleSync, syncPath } from '../../../src/server/accountSync';
import { MARKER_KEY, SyncCore, type Base, type Bases, type Library, type Meta, type Remote } from '../../../src/client/sync/core';
import { syncDatabase } from '../../server/syncDatabase';

export const NOTES = 'blanklearn:notes:v1';
export const SETS = 'blanklearn:recent:v1';
export const FOLDERS = 'blanklearn:folders:v1';
export const PROGRESS = 'blanklearn:set:v1:';
export const MEDIA = 'blanklearn:media:v1:';

export class Cut extends Error {}

/** One account's server: the real handlers over real SQLite. */
export class Account {
  readonly db = syncDatabase();
  constructor(readonly id = 'account') {}
  async request(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
    const url = new URL(`https://study.example${syncPath}${path}`);
    const request = new Request(url, { ...init, headers: { 'X-Sync-Account': this.id } });
    const response = await handleSync(request, url, this.db, this.id, new Uint8Array(32), (body, status = 200) => new Response(body, { status }));
    return { status: response.status, body: await response.json() };
  }
  async items(): Promise<Map<string, string | null>> {
    return new Map((this.db.sqlite.prepare('SELECT key, value FROM items').all() as Array<{ key: string; value: string | null }>).map((row) => [row.key, row.value]));
  }
}

/** A browser that can go offline, lose an answer, or be closed at any step. */
export class Device implements Library, Bases, Remote {
  /** What the screens show, and what is safely on disk. */
  shown = new Map<string, string>();
  disk = new Map<string, string>();
  savedMeta: Meta | null = null;
  savedBases = new Map<string, Base>();
  online = true;
  /** Fails at the nth step from now; every await is a step. */
  cutIn = Infinity;
  /** Runs at every step, for edits made while a sync is under way. */
  onStep: (() => void) | null = null;
  requests = 0;
  core: SyncCore;

  constructor(readonly account: Account, readonly name = 'device') {
    this.core = new SyncCore(this, this, this, account.id);
  }
  /** Closed and opened again: only what reached the disk is left. */
  reopen(): void {
    this.shown = new Map(this.disk);
    this.core = new SyncCore(this, this, this, this.account.id);
  }
  private step(): void {
    this.onStep?.();
    this.cutIn -= 1;
    if (this.cutIn <= 0) throw new Cut();
  }

  get = (key: string) => this.shown.get(key) ?? null;
  set = (key: string, value: string | null) => { if (value === null) this.shown.delete(key); else this.shown.set(key, value); };
  keys = () => [...this.shown.keys()];
  stored = async () => {
    this.step();
    this.disk = new Map(this.shown);
    return () => true;
  };
  reread = async () => { this.step(); };

  meta = async () => { this.step(); return this.savedMeta && { ...this.savedMeta }; };
  all = async () => { this.step(); return new Map(this.savedBases); };
  save = async (meta: Meta, changes: ReadonlyMap<string, Base>, reset = false) => {
    this.step();
    if (reset) this.savedBases = new Map();
    changes.forEach((base, key) => this.savedBases.set(key, base));
    this.savedMeta = { ...meta };
  };

  private async send(path: string, init?: RequestInit): Promise<any> {
    if (!this.online) throw new TypeError('offline');
    this.step();
    this.requests += 1;
    const { status, body } = await this.account.request(path, init);
    // The answer can be lost after the server did the work.
    this.step();
    if (status !== 200) throw Object.assign(new Error(body.error), { status });
    return body;
  }
  pull = (seq: number, after: string) => this.send(`?seq=${seq}&after=${encodeURIComponent(after)}`);
  one = (key: string) => this.send(`?key=${key}`);
  open = () => this.send('/open', { method: 'POST' });
  push = (gen: string, body: string) => this.send(`/push?gen=${gen}`, { method: 'POST', body });

  rows = (key: string): any[] => JSON.parse(this.get(key) ?? '[]');
  put(key: string, ...rows: any[]): void {
    const ids = new Set(rows.map((row) => row.id));
    this.set(key, JSON.stringify([...rows, ...this.rows(key).filter((row) => !ids.has(row.id))]));
  }
  remove(key: string, id: string): void {
    const rows = this.rows(key).filter((row) => row.id !== id);
    this.set(key, rows.length ? JSON.stringify(rows) : null);
  }
  row = (key: string, id: string): any => this.rows(key).find((row) => row.id === id);
  progress = (id: string): any => JSON.parse(this.get(PROGRESS + id) ?? 'null');
  async sync(): Promise<void> {
    if (!this.get(MARKER_KEY)) await this.core.link();
    await this.core.sync();
  }
}

export const note = (id: string, body: string, at = 1, more: object = {}) => ({ id, title: `Note ${id}`, body, folderId: null, createdAt: 1, updatedAt: at, setId: null, ...more });
export const set = (id: string, sourceMarkdown: string, at = 1, more: object = {}) => ({ id, title: 'Set', sourceMarkdown, difficulty: 50, blankCount: 2, updatedAt: at, score: null, ...more });
/** Everything synced, for comparing two devices. */
export const library = (device: Device): Record<string, unknown> =>
  Object.fromEntries(
    device.keys().filter((key) => key !== MARKER_KEY).sort().map((key) => {
      const value = JSON.parse(device.get(key)!);
      return [key, Array.isArray(value) ? [...value].sort((a, b) => (a.id < b.id ? -1 : 1)) : value];
    })
  );

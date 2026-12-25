/**
 * One sync: fetch what other devices saved, merge it into this library, send
 * what is new here. Knows nothing of the browser (engine.ts wires it up), so
 * tests can run several devices against one account and interrupt them anywhere.
 *
 * The order of the steps is what keeps notes safe. `bases` remembers, per item,
 * the version this device and the account last agreed on; anything that differs
 * from it is a change made here. So a base is only ever moved forward after the
 * library has durably stored what goes with it: stopping between any two steps
 * makes the next sync repeat work, never mistake missing data for a deletion.
 */
import { canonical, isJson, mergeRow, mergeSetProgress, sharedProgress, withDrafts, type Json, type RowKind } from './merge';
import { pack, unpack } from './pack';

export interface Library {
  get(key: string): string | null;
  /** Write (null removes) and refresh the screens. */
  set(key: string, value: string | null): void;
  keys(): string[];
  /** Resolves once writes settle, to whether a key's current value is safely stored. */
  stored(keys: readonly string[]): Promise<(key: string) => boolean>;
  /** Catch up with what other tabs stored. */
  reread(): Promise<void>;
}

/** `v` is the agreed text (null: deleted; pictures never change, so just ''). `p` was sent, and no answer came yet. */
export type Base = { s: number; v: string | null; p?: string | null };
export type Meta = { token: string; seq: number; after: string; rev: string };
export interface Bases {
  meta(): Promise<Meta | null>;
  all(): Promise<Map<string, Base>>;
  /** Store together or not at all; `reset` drops every older base first. */
  save(meta: Meta, changes: ReadonlyMap<string, Base>, reset?: boolean): Promise<void>;
}

export type RemoteItem = [key: string, seq: number, value: string | null];
/** `keys`: the version of the AI keys the account holds (keys.ts). */
export type Page = { gen: string | null; seq: number; more: boolean; items: RemoteItem[]; keys?: number };
export interface Remote {
  pull(seq: number, after: string): Promise<Page>;
  one(key: string): Promise<Page>;
  open(): Promise<{ gen: string }>;
  push(gen: string, body: string): Promise<{ seq: number | null; accepted: string[] }>;
}

export type StopReason = 'gone' | 'other' | 'unlinked' | 'full' | 'storage' | 'unreadable' | 'update' | 'busy' | 'paused';
/** A sync that can't finish, and why. Anything else thrown is a failed request. */
export class SyncStop extends Error {
  constructor(readonly reason: StopReason) {
    super(reason);
  }
}

/** Written into the library itself, so clearing or replacing the library also forgets whose it was. */
export const MARKER_KEY = 'blanklearn:sync:v1';
export type Marker = { account: string; gen: string; token: string };

export const PROGRESS = 'blanklearn:set:v1:';
export const MEDIA = 'blanklearn:media:v1:';
export const COLLECTIONS: ReadonlyArray<{ prefix: string; kind: RowKind; key: string }> = [
  { prefix: 'f', kind: 'folders', key: 'blanklearn:folders:v1' },
  { prefix: 'n', kind: 'notes', key: 'blanklearn:notes:v1' },
  { prefix: 'r', kind: 'sets', key: 'blanklearn:recent:v1' },
  { prefix: 'q', kind: 'quizzes', key: 'blanklearn:quizzes:v1' },
  { prefix: 'd', kind: 'decks', key: 'blanklearn:decks:v1' }
];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MEDIA_ID = /^[a-z0-9]{6,24}$/;
const MEDIA_REFERENCE = /media:([a-z0-9]{6,24})/g;
export const syncs = (key: string): boolean => key.startsWith(PROGRESS) || key.startsWith(MEDIA) || COLLECTIONS.some((one) => one.key === key);

const MAX_ITEM = 1_400_000;
const MAX_BATCH = 700_000;
const MAX_BATCH_ITEMS = 400;
/** After every key of the same push. */
const LAST = '~';
const ROUNDS = 6;

const randomId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 20);
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export function readMarker(library: Pick<Library, 'get'>): Marker | null {
  const value = parse(library.get(MARKER_KEY) ?? 'null');
  return isJson(value) && typeof value.account === 'string' && typeof value.gen === 'string' && typeof value.token === 'string' ? (value as Marker) : null;
}

type Snapshot = {
  rows: Map<string, Json[]>;
  /** Everything but pictures: item key to its text. */
  items: Map<string, string>;
  /** Pictures those texts show. */
  pictures: Set<string>;
  /** Stored here but unreadable, so neither sent nor taken for deleted. */
  damaged: Set<string>;
};

export class SyncCore {
  private bases = new Map<string, Base>();
  private rev: string | null = null;
  private texts = new Map<string, { raw: string; rows: Json[]; items: Array<[string, string]> }>();
  private progress = new Map<string, { raw: string; text: string | null }>();
  /** Items over the size limit, which stay on this device only. */
  readonly tooBig = new Set<string>();
  /** Pictures already asked for once and not there. */
  private missing = new Set<string>();

  constructor(
    private readonly library: Library,
    private readonly store: Bases,
    private readonly remote: Remote,
    private readonly account: string,
    private readonly active: () => boolean = () => true
  ) {}

  /** Tie this library to the account. Whatever is in both is merged by the first sync. */
  async link(): Promise<void> {
    this.requireActive();
    const { gen } = await this.remote.open();
    this.requireActive();
    const marker: Marker = { account: this.account, gen, token: randomId() };
    this.library.set(MARKER_KEY, JSON.stringify(marker));
    if (!(await this.library.stored([MARKER_KEY]))(MARKER_KEY)) throw new SyncStop('storage');
  }

  /** Changes here that the account doesn't have yet. */
  async unsynced(): Promise<number> {
    await this.load();
    return this.changes(this.read()).length;
  }

  async sync(): Promise<void> {
    let meta = await this.load();
    let filled = false;
    for (let round = 0; round < ROUNDS; round += 1) {
      const pulled = await this.pull(meta);
      meta = pulled.meta;
      // Nothing newer came, yet the last push was turned down whole: there is no room.
      if (filled && !pulled.count) throw new SyncStop('full');
      const pushed = await this.push(meta);
      meta = pushed.meta;
      if (pushed.done) return;
      filled = pushed.refused;
    }
    throw new SyncStop('busy');
  }

  /** This library's marker, checked again before every step that trusts the library: it may have been cleared meanwhile. */
  private requireActive(): void {
    if (!this.active()) throw new SyncStop('paused');
  }

  private marker(meta?: Meta): Marker {
    this.requireActive();
    const marker = readMarker(this.library);
    if (!marker || (meta && marker.token !== meta.token)) throw new SyncStop('unlinked');
    if (marker.account !== this.account) throw new SyncStop('other');
    return marker;
  }

  private async load(): Promise<Meta> {
    const marker = this.marker();
    const meta = await this.store.meta();
    if (!meta || meta.token !== marker.token) return this.reset(marker);
    if (meta.rev !== this.rev) {
      // Another tab synced last (or this one just opened): its bases are newer, so the library must be too.
      this.bases = await this.store.all();
      await this.library.reread();
      this.marker(meta);
      this.rev = meta.rev;
    }
    return meta;
  }

  private async reset(marker: Marker): Promise<Meta> {
    const meta = { token: marker.token, seq: 0, after: '', rev: '' };
    this.bases = new Map();
    return this.save(meta, new Map(), true);
  }

  private async save(meta: Meta, changes: ReadonlyMap<string, Base>, reset = false): Promise<Meta> {
    this.requireActive();
    const next = { ...meta, rev: randomId() };
    await this.store.save(next, changes, reset);
    changes.forEach((base, key) => this.bases.set(key, base));
    this.rev = next.rev;
    return next;
  }

  private read(): Snapshot {
    const snapshot: Snapshot = { rows: new Map(), items: new Map(), pictures: new Set(), damaged: new Set() };
    const sets = new Set<string>();
    const look = (text: string) => {
      for (const match of text.matchAll(MEDIA_REFERENCE)) snapshot.pictures.add(match[1]!);
    };
    for (const { prefix, key } of COLLECTIONS) {
      const raw = this.library.get(key) ?? '[]';
      let known = this.texts.get(key);
      if (known?.raw !== raw) {
        const rows = parse(raw);
        // Damaged, or from a newer version: reading it as empty would delete it everywhere.
        if (!Array.isArray(rows) || !rows.every(isJson)) throw new SyncStop('unreadable');
        known = { raw, rows, items: rows.filter((row) => ID.test(String(row.id))).map((row) => [`${prefix}:${String(row.id)}`, canonical(row)]) };
        this.texts.set(key, known);
      }
      snapshot.rows.set(key, known.rows);
      for (const [item, text] of known.items) {
        snapshot.items.set(item, text);
        look(text);
        if (prefix === 'r') sets.add(item.slice(2));
      }
    }
    for (const id of sets) {
      const raw = this.library.get(PROGRESS + id);
      if (raw === null) continue;
      let known = this.progress.get(id);
      if (known?.raw !== raw) {
        const progress = parse(raw);
        known = { raw, text: isJson(progress) ? canonical(sharedProgress(progress)) : null };
        this.progress.set(id, known);
      }
      if (known.text === null) {
        snapshot.damaged.add(`p:${id}`);
        continue;
      }
      snapshot.items.set(`p:${id}`, known.text);
      look(known.text);
    }
    return snapshot;
  }

  private async pull(from: Meta): Promise<{ meta: Meta; count: number }> {
    let meta = from;
    const found = new Map<string, { s: number; v: string | null }>();
    for (let more = true; more; ) {
      const page = await this.remote.pull(meta.seq, meta.after);
      if (page.gen === null || page.gen !== this.marker(from).gen) throw new SyncStop('gone');
      if (page.seq < meta.seq) {
        // The account went back in time (restored from a copy): agree on everything again.
        meta = await this.reset(this.marker(from));
        found.clear();
        continue;
      }
      for (const [key, s, value] of page.items) {
        const v = value === null ? null : unpack(value);
        if (value !== null && v === null) throw new SyncStop('update');
        found.set(key, { s, v });
      }
      const last = page.items.at(-1);
      meta = page.more && last ? { ...meta, seq: last[1], after: last[0] } : { ...meta, seq: page.seq, after: LAST };
      more = page.more;
    }
    if (found.size) meta = await this.apply(meta, found);
    return { meta, count: found.size };
  }

  private async apply(meta: Meta, found: Map<string, { s: number; v: string | null }>): Promise<Meta> {
    const agreed = new Map<string, Base>();
    // Pictures first, so no note ever shows a gap where one is on its way.
    for (const [key, { s, v }] of found) {
      const id = key.slice(2);
      if (!key.startsWith('m:') || !MEDIA_ID.test(id) || v === null) continue;
      this.marker(meta);
      if (this.library.get(MEDIA + id) === null) await this.write(MEDIA + id, v);
      agreed.set(key, { s, v: '' });
    }

    // From here to the last write nothing waits, so no edit can slip in between.
    this.marker(meta);
    const local = this.read();
    const touched = new Set<string>();
    const write = (key: string, value: string | null) => {
      this.library.set(key, value);
      touched.add(key);
    };
    for (const { prefix, kind, key } of COLLECTIONS) {
      const before = local.rows.get(key)!;
      const rows = new Map(before.map((row) => [String(row.id), row]));
      const added: Json[] = [];
      let changed = false;
      for (const [item, { s, v }] of found) {
        const id = item.slice(2);
        if (!item.startsWith(`${prefix}:`) || !ID.test(id)) continue;
        const base = this.bases.get(item);
        if (base && s <= base.s) continue;
        agreed.set(item, { s, v });
        // This device's own push, whose answer never arrived.
        if (base?.p !== undefined && base.p === v) continue;
        const mine = rows.get(id);
        if (v === null) {
          // Deleted there. An edit made here since then keeps it.
          if (mine && base && local.items.get(item) === base.v) {
            rows.delete(id);
            changed = true;
          }
          continue;
        }
        const theirs = parse(v);
        if (!isJson(theirs) || theirs.id !== id) continue;
        if (!mine) {
          // Deleted here. It comes back only if the other device changed it since.
          if (base?.v === v) continue;
          rows.set(id, theirs);
          added.push(theirs);
          changed = true;
          continue;
        }
        const was = base?.v ? parse(base.v) : null;
        const { row, copy } = mergeRow(kind, isJson(was) ? was : null, mine, theirs);
        if (row !== mine) {
          rows.set(id, row);
          changed = true;
        }
        if (copy && !rows.has(String(copy.id))) {
          rows.set(String(copy.id), copy);
          added.push(copy);
          changed = true;
        }
      }
      if (!changed) continue;
      const fresh = new Set(added.map((row) => String(row.id)));
      const next = [...fresh, ...before.map((row) => String(row.id)).filter((id) => rows.has(id) && !fresh.has(id))].map((id) => rows.get(id)!);
      write(key, next.length ? JSON.stringify(next) : null);
    }

    const now = this.read();
    for (const [item, { s, v }] of found) {
      const id = item.slice(2);
      const base = this.bases.get(item);
      if (item.startsWith('p:') && ID.test(id)) {
        if (base && s <= base.s) continue;
        agreed.set(item, { s, v });
        if (base?.p !== undefined && base.p === v) continue;
        const raw = this.library.get(PROGRESS + id);
        const stored = raw === null ? null : parse(raw);
        const mine = isJson(stored) ? stored : null;
        if (v === null) {
          // A set that stays keeps its progress.
          if (mine && !now.items.has(`r:${id}`)) write(PROGRESS + id, null);
          continue;
        }
        const theirs = parse(v);
        if (!isJson(theirs)) continue;
        const was = base?.v ? parse(base.v) : null;
        const shared = mine && sharedProgress(mine);
        const merged = shared ? mergeSetProgress(isJson(was) ? was : null, shared, theirs) : theirs;
        if (!shared || canonical(merged) !== canonical(shared)) write(PROGRESS + id, JSON.stringify(withDrafts(merged, mine)));
      } else if (item.startsWith('m:') && v === null) {
        agreed.set(item, { s, v });
        if (!now.pictures.has(id) && MEDIA_ID.test(id) && this.library.get(MEDIA + id) !== null) write(MEDIA + id, null);
      }
    }
    // Progress of a set deleted there goes with it, even when only the set was in this fetch.
    for (const [item, { v }] of found) {
      const id = item.slice(2);
      if (item.startsWith('r:') && v === null && !now.items.has(item) && this.library.get(PROGRESS + id) !== null) write(PROGRESS + id, null);
    }

    await this.settle([...touched], meta);
    return this.save(meta, agreed);
  }

  private async write(key: string, value: string | null): Promise<void> {
    this.library.set(key, value);
    if (!(await this.library.stored([key]))(key)) throw new SyncStop('storage');
  }

  /** Only go on once these are safely stored; typing meanwhile may take another moment. */
  private async settle(keys: readonly string[], meta: Meta): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      const safe = await this.library.stored(keys);
      this.marker(meta);
      if (keys.every(safe)) return;
      if (tries === 5) throw new SyncStop('storage');
    }
  }

  /** What to send: the item, the version it was made from, and its text (null: deleted). */
  private changes(local: Snapshot): Array<[key: string, seq: number, text: string | null]> {
    const gone: Array<[string, number, null]> = [];
    const pictures: Array<[string, number, string]> = [];
    const rest: Array<[string, number, string]> = [];
    for (const [key, base] of this.bases) {
      if (base.v === null) continue;
      const id = key.slice(2);
      const here = key.startsWith('m:') ? local.pictures.has(id) || this.library.get(MEDIA + id) !== null : local.items.has(key) || local.damaged.has(key);
      if (!here) gone.push([key, base.s, null]);
    }
    for (const id of local.pictures) {
      const base = this.bases.get(`m:${id}`);
      const picture = base && base.v !== null ? null : this.library.get(MEDIA + id);
      if (picture !== null) pictures.push([`m:${id}`, base?.s ?? 0, picture]);
    }
    for (const [key, text] of local.items) {
      const base = this.bases.get(key);
      if (!base || base.v !== text) rest.push([key, base?.s ?? 0, text]);
    }
    // Deletions first: they make room. Pictures before the notes that show them.
    return [...gone, ...pictures, ...rest];
  }

  private async push(from: Meta): Promise<{ meta: Meta; done: boolean; refused: boolean }> {
    let meta = from;
    const keys = [MARKER_KEY, ...COLLECTIONS.map((one) => one.key), ...this.library.keys().filter((key) => key.startsWith(PROGRESS))];
    const safe = await this.library.stored(keys);
    const { gen } = this.marker(meta);
    const local = this.read();
    // Something is still being written: sending it before it is stored here could undo it later.
    if (!keys.every(safe)) return { meta, done: false, refused: false };
    const changes = this.changes(local);
    const wanted = [...local.pictures].filter((id) => this.library.get(MEDIA + id) === null && !this.missing.has(id) && this.bases.get(`m:${id}`)?.v !== null);

    let again = false;
    this.tooBig.clear();
    const ready: Array<{ key: string; text: string | null; json: string }> = [];
    let size = 0;
    const flush = async () => {
      if (!ready.length) return true;
      const batch = ready.splice(0);
      size = 0;
      const remember = (item: (typeof batch)[number]) => (item.key.startsWith('m:') && item.text !== null ? '' : item.text);
      // Remembered before sending: if the answer is lost, the next fetch must know this was ours.
      meta = await this.save(meta, new Map(batch.map((item) => [item.key, { ...(this.bases.get(item.key) ?? { s: 0, v: null }), p: remember(item) }])));
      const answer = await this.remote.push(gen, `[${batch.map((item) => item.json).join(',')}]`);
      this.marker(meta);
      const accepted = new Set(answer.accepted);
      if (accepted.size < batch.length) again = true;
      if (answer.seq === null) return false;
      const seq = answer.seq;
      // Nobody else saved in between, so there is nothing of theirs to fetch.
      if (seq === meta.seq + 1) meta = { ...meta, seq, after: LAST };
      meta = await this.save(meta, new Map(batch.filter((item) => accepted.has(item.key)).map((item) => [item.key, { s: seq, v: remember(item) }])));
      // Progress fetched for a set that was already deleted here.
      this.marker(meta);
      const sets = this.read().items;
      for (const { key, text } of batch) {
        const id = key.slice(2);
        if (key.startsWith('p:') && text === null && accepted.has(key) && !sets.has(`r:${id}`) && this.library.get(PROGRESS + id) !== null) this.library.set(PROGRESS + id, null);
      }
      return true;
    };
    for (const [key, seq, text] of changes) {
      const value = text === null ? null : pack(text, !key.startsWith('m:'));
      if (value !== null && value.length > MAX_ITEM) {
        this.tooBig.add(key);
        continue;
      }
      const json = JSON.stringify([key, seq, value]);
      // Deletions go on their own: an account with no room left still takes them.
      const last = ready.at(-1);
      if (last && (ready.length === MAX_BATCH_ITEMS || size + json.length > MAX_BATCH || (last.text === null) !== (text === null))) {
        if (!(await flush())) return { meta, done: false, refused: true };
      }
      ready.push({ key, text, json });
      size += json.length;
    }
    if (!(await flush())) return { meta, done: false, refused: true };

    // A note that came back after its picture was cleaned up here.
    for (const id of wanted) {
      const page = await this.remote.one(`m:${id}`);
      const [, s, value] = page.items[0] ?? [];
      const picture = typeof value === 'string' ? unpack(value) : null;
      this.marker(meta);
      if (picture === null || s === undefined) {
        this.missing.add(id);
        continue;
      }
      await this.write(MEDIA + id, picture);
      meta = await this.save(meta, new Map([[`m:${id}`, { s, v: '' }]]));
    }
    return { meta, done: !again, refused: false };
  }
}

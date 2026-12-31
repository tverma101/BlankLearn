// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_ACCOUNT_BYTES } from '../../../src/server/accountSync';
import { MARKER_KEY } from '../../../src/client/sync/core';
import { fromBase64, pack, toBase64, unpack } from '../../../src/client/sync/pack';
import { Account, Cut, Device, FOLDERS, library, MEDIA, note, NOTES, PROGRESS, set, SETS } from './devices';

const pair = async () => {
  const account = new Account();
  const [laptop, phone] = [new Device(account, 'laptop'), new Device(account, 'phone')];
  return { account, laptop, phone };
};
const settle = async (...devices: Device[]) => {
  for (let i = 0; i < 3; i += 1) for (const device of devices) await device.sync();
};
const card = (n: number) => `card_${String(n).padStart(16, '0')}`;

describe('syncing two devices', () => {
  it('brings everything to a new device, and joins what each had before signing in', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'Cells ![](media:pic001)'), note('bbbbbb', 'Atoms', 1, { folderId: 'foldr1' }));
    laptop.put(FOLDERS, { id: 'foldr1', name: 'Science', parentId: null, createdAt: 1, updatedAt: 1 });
    laptop.put(SETS, set('set001', 'The **cell**'));
    laptop.set(`${PROGRESS}set001`, JSON.stringify({ starred: [card(1)], testBest: 80, testDraft: { mine: true } }));
    laptop.set(`${MEDIA}pic001`, '{"v":1,"mime":"image/png","data":"AAAA","at":1}');
    laptop.set(`${MEDIA}unused`, '{"v":1,"mime":"image/png","data":"BBBB","at":1}');
    laptop.set('blanklearn:settings:v1', '{"secret":"stays"}');
    phone.put(NOTES, note('cccccc', 'Written on the phone'));
    await settle(laptop, phone);

    expect(phone.rows(NOTES).map((row) => row.id).sort()).toEqual(['aaaaaa', 'bbbbbb', 'cccccc']);
    expect(phone.row(SETS, 'set001')).toEqual(laptop.row(SETS, 'set001'));
    expect(phone.get(`${MEDIA}pic001`)).toBe(laptop.get(`${MEDIA}pic001`));
    expect(laptop.row(NOTES, 'cccccc').body).toBe('Written on the phone');
    // A half-finished test stays where it is being taken; settings and unused pictures never leave.
    expect(phone.progress('set001')).toEqual({ starred: [card(1)], testBest: 80 });
    expect(laptop.progress('set001').testDraft).toEqual({ mine: true });
    expect(phone.get('blanklearn:settings:v1')).toBeNull();
    expect(phone.get(`${MEDIA}unused`)).toBeNull();
  });

  it('sends nothing when nothing changed', async () => {
    const { account, laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    await settle(laptop, phone);
    const before = JSON.stringify(account.db.sqlite.prepare('SELECT seq FROM accounts').get());
    // The same data written with its fields in another order is not a change.
    phone.set(NOTES, JSON.stringify([Object.fromEntries(Object.entries(phone.row(NOTES, 'aaaaaa')).reverse())]));
    const requests = phone.requests;
    await settle(phone);
    expect(phone.requests - requests).toBe(3);
    expect(JSON.stringify(account.db.sqlite.prepare('SELECT seq FROM accounts').get())).toBe(before);
  });

  it('combines edits to different parts of one note', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'Intro\n\nMiddle\n\nEnd'));
    await settle(laptop, phone);
    laptop.put(NOTES, note('aaaaaa', 'Better intro\n\nMiddle\n\nEnd', 2));
    phone.put(NOTES, note('aaaaaa', 'Intro\n\nMiddle\n\nEnd\nand more', 3));
    await settle(laptop, phone);
    for (const device of [laptop, phone]) {
      expect(device.rows(NOTES)).toHaveLength(1);
      expect(device.row(NOTES, 'aaaaaa').body).toBe('Better intro\n\nMiddle\n\nEnd\nand more');
    }
  });

  it('keeps both versions when the same line was rewritten twice', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'Draft'));
    await settle(laptop, phone);
    laptop.put(NOTES, note('aaaaaa', 'Laptop text', 5));
    phone.put(NOTES, note('aaaaaa', 'Phone text', 4));
    await settle(laptop, phone);
    expect(library(laptop)).toEqual(library(phone));
    expect(phone.rows(NOTES)).toHaveLength(2);
    expect(phone.row(NOTES, 'aaaaaa').body).toBe('Laptop text');
    expect(phone.rows(NOTES).find((row) => row.id !== 'aaaaaa')).toMatchObject({ body: 'Phone text', title: 'Note aaaaaa (other copy)', id: expect.stringMatching(/^[a-z0-9]{6,24}$/) });
  });

  it('passes deletions on, but an edit made meanwhile wins', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'Kept'), note('bbbbbb', 'Edited later'), note('cccccc', 'Deleted'));
    laptop.put(SETS, set('set001', 'Going'));
    laptop.set(`${PROGRESS}set001`, '{"testBest":50}');
    await settle(laptop, phone);
    laptop.remove(NOTES, 'bbbbbb');
    laptop.remove(NOTES, 'cccccc');
    laptop.remove(SETS, 'set001');
    laptop.set(`${PROGRESS}set001`, null);
    phone.put(NOTES, note('bbbbbb', 'Edited later, offline', 9));
    await settle(laptop, phone);
    expect(library(laptop)).toEqual(library(phone));
    expect(phone.rows(NOTES).map((row) => row.body).sort()).toEqual(['Edited later, offline', 'Kept']);
    expect(phone.get(SETS)).toBeNull();
    expect(phone.progress('set001')).toBeNull();
  });

  it('keeps a set’s progress when the set itself outlives a deletion', async () => {
    const { laptop, phone } = await pair();
    laptop.put(SETS, set('set001', 'Text'));
    laptop.set(`${PROGRESS}set001`, '{"testBest":50}');
    await settle(laptop, phone);
    laptop.remove(SETS, 'set001');
    laptop.set(`${PROGRESS}set001`, null);
    phone.put(SETS, set('set001', 'Text', 9, { title: 'Renamed' }));
    await settle(laptop, phone);
    for (const device of [laptop, phone]) {
      expect(device.row(SETS, 'set001').title).toBe('Renamed');
      expect(device.progress('set001')).toEqual({ testBest: 50 });
    }
  });

  it('counts study done on both devices', async () => {
    const { laptop, phone } = await pair();
    const review = (seen: number, lastReview: number) => ({ box: 2, due: lastReview + 3, seen, misses: 0, fsrs: { lastReview } });
    const sitting = (at: number) => ({ at, mode: 'learn', correct: 1, total: 1, missed: [] });
    laptop.put(SETS, set('set001', 'Text'));
    laptop.set(`${PROGRESS}set001`, JSON.stringify({ starred: [card(1), card(2)], testBest: 50, matchBest: 90, review: { [card(1)]: review(1, 10) }, attempts: [sitting(1)] }));
    await settle(laptop, phone);
    laptop.set(`${PROGRESS}set001`, JSON.stringify({ starred: [card(2)], testBest: 70, matchBest: 80, review: { [card(1)]: review(2, 11), [card(2)]: review(1, 11) }, attempts: [sitting(1), sitting(2)], edits: { changed: { [card(1)]: { term: 'L', definition: 'l' } } } }));
    phone.set(`${PROGRESS}set001`, JSON.stringify({ starred: [card(1), card(2), card(3)], testBest: 60, matchBest: 85, review: { [card(1)]: review(3, 12) }, attempts: [sitting(1), sitting(3)], edits: { changed: { [card(1)]: { term: 'P', definition: 'p' } } } }));
    await settle(laptop, phone);
    expect(library(laptop)).toEqual(library(phone));
    const progress = phone.progress('set001');
    expect(progress.starred.sort()).toEqual([card(2), card(3)]);
    expect(progress).toMatchObject({ testBest: 70, matchBest: 80, review: { [card(1)]: review(3, 12), [card(2)]: review(1, 11) } });
    expect(progress.attempts.map((one: { at: number }) => one.at)).toEqual([1, 2, 3]);
    // The same card reworded on both: both wordings survive.
    expect([progress.edits.changed[card(1)].term, progress.edits.added[0].term].sort()).toEqual(['L', 'P']);
  });

  it('deletes a picture with its note, and brings it back if the note stays', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', '![](media:pic001)'), note('bbbbbb', '![](media:pic002)'));
    for (const id of ['pic001', 'pic002']) laptop.set(MEDIA + id, `{"data":"${id}"}`);
    await settle(laptop, phone);
    for (const id of ['aaaaaa', 'bbbbbb']) laptop.remove(NOTES, id);
    for (const id of ['pic001', 'pic002']) laptop.set(MEDIA + id, null);
    phone.put(NOTES, note('bbbbbb', 'Still using ![](media:pic002)', 9));
    await phone.sync();
    await settle(laptop, phone);
    expect(library(laptop)).toEqual(library(phone));
    expect(laptop.get(`${MEDIA}pic001`)).toBeNull();
    expect(laptop.get(`${MEDIA}pic002`)).toBe('{"data":"pic002"}');
  });

  it('never reads a cleared or replaced library as deletions', async () => {
    const { account, laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'Precious'));
    await settle(laptop, phone);
    // The browser clears the library but keeps what sync remembered.
    phone.shown.clear();
    phone.disk.clear();
    phone.reopen();
    await expect(phone.core.sync()).rejects.toMatchObject({ reason: 'unlinked' });
    await phone.sync();
    expect(phone.row(NOTES, 'aaaaaa').body).toBe('Precious');
    // Cleared while a sync is under way.
    laptop.put(NOTES, note('bbbbbb', 'Second'));
    let steps = 0;
    laptop.onStep = () => { if ((steps += 1) === 3) laptop.shown.clear(); };
    await expect(laptop.core.sync()).rejects.toMatchObject({ reason: 'unlinked' });
    expect((await account.items()).get('n:aaaaaa')).not.toBeNull();
    // What sync remembered is lost instead: everything is compared again, and nothing doubles.
    phone.savedMeta = null;
    phone.savedBases.clear();
    phone.reopen();
    await phone.sync();
    expect(phone.rows(NOTES)).toHaveLength(1);
  });

  it('stops for a damaged library instead of guessing', async () => {
    const { account, laptop } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    laptop.put(SETS, set('set001', 'Text'));
    laptop.set(`${PROGRESS}set001`, '{"testBest":50}');
    await laptop.sync();
    const stored = [...(await account.items())];
    laptop.set(`${PROGRESS}set001`, '{broken');
    await laptop.sync();
    laptop.set(NOTES, '[{"id":"aaa');
    await expect(laptop.sync()).rejects.toMatchObject({ reason: 'unreadable' });
    expect([...(await account.items())]).toEqual(stored);
  });

  it('turns itself off when the account’s copy was deleted', async () => {
    const { account, laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    await settle(laptop, phone);
    await account.request('/delete', { method: 'POST' });
    await expect(phone.sync()).rejects.toMatchObject({ reason: 'gone' });
    laptop.set(MARKER_KEY, null);
    await laptop.sync();
    await expect(phone.sync()).rejects.toMatchObject({ reason: 'gone' });
    expect(phone.row(NOTES, 'aaaaaa').body).toBe('One');
  });

  it('agrees again after the account is restored from an older copy', async () => {
    const { account, laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    await settle(laptop, phone);
    const rows = account.db.sqlite.prepare('SELECT * FROM items').all() as Array<Record<string, string>>;
    laptop.put(NOTES, note('bbbbbb', 'Two'));
    await settle(laptop, phone);
    account.db.sqlite.exec('DELETE FROM items; UPDATE accounts SET seq = 1');
    for (const row of rows) account.db.sqlite.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?)').run(row.account!, row.key!, row.seq!, row.size!, row.value!);
    await settle(laptop, phone);
    expect(library(laptop)).toEqual(library(phone));
    expect(phone.rows(NOTES)).toHaveLength(2);
  });

  it('says when the account is full, and still syncs deletions', async () => {
    const { account, laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    await settle(laptop, phone);
    account.db.sqlite.prepare('UPDATE accounts SET bytes = ?').run(MAX_ACCOUNT_BYTES + 100_000);
    laptop.put(NOTES, note('bbbbbb', 'No room'));
    laptop.remove(NOTES, 'aaaaaa');
    await expect(laptop.sync()).rejects.toMatchObject({ reason: 'full' });
    await phone.sync();
    expect(phone.rows(NOTES)).toEqual([]);
    expect(laptop.rows(NOTES)).toHaveLength(1);
    account.db.sqlite.prepare('UPDATE accounts SET bytes = 0').run();
    await settle(laptop, phone);
    expect(phone.row(NOTES, 'bbbbbb').body).toBe('No room');
  });

  it('leaves an oversized item on its device and syncs the rest', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', '![](media:huge01)'));
    laptop.set(`${MEDIA}huge01`, `{"data":"${'A'.repeat(1_500_000)}"}`);
    await settle(laptop, phone);
    expect([...laptop.core.tooBig]).toEqual(['m:huge01']);
    expect(phone.rows(NOTES)).toHaveLength(1);
  });

  it('knows its own change when the answer was lost', async () => {
    const { laptop, phone } = await pair();
    laptop.put(NOTES, note('aaaaaa', 'One'));
    await settle(laptop, phone);
    for (let cut = 1; cut < 16; cut += 1) {
      laptop.put(NOTES, note('aaaaaa', `Version ${cut}`, cut * 10));
      laptop.cutIn = cut;
      await laptop.sync().catch((error) => expect(error).toBeInstanceOf(Cut));
      laptop.cutIn = Infinity;
      // More was typed before the next try.
      laptop.put(NOTES, note('aaaaaa', `Version ${cut}, continued`, cut * 10 + 1));
      laptop.disk = new Map(laptop.shown);
      laptop.reopen();
      await settle(laptop, phone);
      expect(phone.rows(NOTES).map((row) => row.body)).toEqual([`Version ${cut}, continued`]);
    }
  });
});

/** Repeatable randomness, so a failing run can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
    return ((state ^ (state >>> 12)) >>> 0) % below;
  };
}

describe('syncing under random use', () => {
  it('never loses writing, and every device ends up the same', async () => {
    for (let seed = 1; seed <= Number(process.env.SYNC_SEEDS ?? 150); seed += 1) {
      const pick = random(seed);
      const account = new Account();
      const devices = [0, 1, 2].map((n) => new Device(account, `device ${n}`));
      let clock = 100;
      let words = 0;
      /** Each version ever written, and whether someone then saw it and replaced or deleted it. */
      const written = new Map<string, boolean>();
      const retire = (body: string) => body.split(/\s+/).forEach((line) => { if (written.has(line)) written.set(line, true); });
      const edit = (device: Device) => {
        const key = pick(4) ? NOTES : SETS;
        const field = key === NOTES ? 'body' : 'sourceMarkdown';
        const rows = device.rows(key);
        const row = rows[pick(rows.length || 1)];
        const action = pick(10);
        clock += pick(3);
        if (!row || action < 2) {
          const line = `<${(words += 1)}>`;
          written.set(line, false);
          const id = `row${seed}x${words}`.padEnd(6, '0');
          device.put(key, key === NOTES ? note(id, line, clock) : set(id, line, clock));
          if (key === SETS) device.set(PROGRESS + id, JSON.stringify({ starred: [], testBest: pick(100) }));
        } else if (action < 3) {
          retire(row[field]);
          device.remove(key, row.id);
          if (key === SETS) device.set(PROGRESS + row.id, null);
        } else if (action < 4) {
          device.put(key, { ...row, title: `Title ${clock}`, updatedAt: clock });
        } else {
          const line = `<${(words += 1)}>`;
          const lines = row[field].split('\n');
          written.set(line, false);
          if (pick(2)) {
            const at = pick(lines.length);
            retire(lines[at]);
            lines[at] = line;
          } else lines.splice(pick(lines.length + 1), 0, line);
          device.put(key, { ...row, [field]: lines.join('\n'), updatedAt: clock });
        }
      };
      for (let step = 0; step < 40; step += 1) {
        const device = devices[pick(3)]!;
        if (pick(5) < 3) edit(device);
        else {
          if (pick(3) === 0) device.cutIn = 1 + pick(14);
          device.onStep = pick(3) ? null : () => { if (!pick(6)) edit(device); };
          await device.sync().catch((error) => {
            if (!(error instanceof Cut)) throw error;
          });
          device.onStep = null;
          if (device.cutIn !== Infinity) {
            device.cutIn = Infinity;
            const how = pick(3);
            // Closed on the spot: the write journal saves the last edits.
            if (how === 1) device.disk = new Map(device.shown);
            // Lost power: what never reached the disk is gone, and only that.
            if (how === 2) for (const value of device.shown.values()) for (const [line] of written) if (value.includes(line) && ![...device.disk.values()].some((kept) => kept.includes(line))) written.set(line, true);
            if (how) device.reopen();
          }
        }
      }
      for (let i = 0; i < 4; i += 1) for (const device of devices) await device.sync();
      const [first, ...others] = devices.map(library);
      for (const other of others) expect(other, `seed ${seed}`).toEqual(first);
      const kept = new Set([...devices[0]!.rows(NOTES), ...devices[0]!.rows(SETS)].flatMap((row) => String(row.body ?? row.sourceMarkdown).split(/\s+/)));
      const lost = [...written].filter(([word, replaced]) => !replaced && !kept.has(word)).map(([word]) => word);
      expect(lost, `seed ${seed}`).toEqual([]);
    }
  }, 120_000);
});

describe('packed sync values', () => {
  it('round-trips a multi-kilobyte text and decodes every base64 byte in order', () => {
    const text = Array.from({ length: 6000 }, (_, i) => String.fromCharCode(32 + ((i * 37) % 90))).join('');
    expect(unpack(pack(text))).toBe(text);
    const bytes = Uint8Array.from({ length: 65_536 }, (_, i) => (i * 131 + 7) % 256);
    expect(Array.from(fromBase64(toBase64(bytes)))).toEqual(Array.from(bytes));
  });
});

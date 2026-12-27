/** Earlier versions of a question: kept, flipped between, capped, and checked when read back. */
import { describe, expect, it } from 'vitest';
import { replySpeech, splitStopped, type ChatMessage } from '../../src/client/ai/chat';
import { MAX_CONVERSATIONS_CHARS, newConversation, parseConversations, saveConversations } from '../../src/client/ai/conversations';
import { MAX_VERSION_CHARS, MAX_VERSIONS, mediaIds, replacing, showVersion, versionCount } from '../../src/client/ai/versions';
import { spokenText } from '../../src/client/speech';

const q = (content: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: 'user', content, at, ...extra });
const a = (content: string, at: number): ChatMessage => ({ role: 'assistant', content, at });
const words = (list: readonly ChatMessage[]) => list.map((m) => m.content);

describe('versions of a question', () => {
  const chat = [q('Q1', 1), a('A1', 2), q('Q2', 3), a('A2', 4)];

  it('keeps what an edit replaces, later messages included, and flips both ways', () => {
    const edited = [replacing(q('Q1b', 5), chat), a('A1b', 6)];
    expect(versionCount(edited[0])).toBe(2);
    const back = showVersion(edited, 0, 0);
    expect(words(back)).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    expect(back[0]!.versions!.index).toBe(0);
    // What was asked since goes with the version it was asked in.
    const more = [...back, q('Q3', 7), a('A3', 8)];
    const forward = showVersion(more, 0, 1);
    expect(words(forward)).toEqual(['Q1b', 'A1b']);
    expect(words(showVersion(forward, 0, 0))).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3']);
  });

  it('keeps versions of a later question inside the version they belong to', () => {
    const later = [chat[0]!, chat[1]!, replacing(q('Q2', 5), chat.slice(2)), a('A2 again', 6)];
    const edited = [replacing(q('Q1b', 7), later), a('A1b', 8)];
    const back = showVersion(edited, 0, 0);
    expect(versionCount(back[2])).toBe(2);
    expect(words(showVersion(back, 2, 0))).toEqual(['Q1', 'A1', 'Q2', 'A2']);
  });

  it('does not count a question that got no reply', () => {
    expect(replacing(q('Q', 2), [q('Q', 1)]).versions).toBeUndefined();
  });

  it('drops the oldest past the limits and always keeps the newest', () => {
    let list = [q('Q', 1), a('A0', 2)];
    for (let i = 1; i < 15; i += 1) list = [replacing(q('Q', i * 10), list), a(`A${i}`, i * 10 + 1)];
    expect(versionCount(list[0])).toBe(MAX_VERSIONS);
    expect(words(showVersion(list, 0, MAX_VERSIONS - 2))[1]).toBe('A13');
    const huge = [q('Q', 1), a('x'.repeat(MAX_VERSION_CHARS), 2)];
    const once = [replacing(q('Q', 3), huge), a('small', 4)];
    expect(versionCount(once[0])).toBe(2);
    expect(words(showVersion([replacing(q('Q', 5), once), a('last', 6)], 0, 0))[1]).toBe('small');
  });

  it('keeps the version on screen when asking again from the oldest', () => {
    let list = [q('Q', 1), a('A0', 2)];
    for (let i = 1; i < MAX_VERSIONS; i += 1) list = [replacing(q('Q', i * 10), list), a(`A${i}`, i * 10 + 1)];
    const again = [replacing(q('Q', 999), showVersion(list, 0, 0)), a('new', 1_000)];
    expect(versionCount(again[0])).toBe(MAX_VERSIONS);
    expect(words(showVersion(again, 0, 0))[1]).toBe('A0');
    expect(words(showVersion(again, 0, 1))[1]).toBe('A2');
  });

  const third = 'x'.repeat(Math.floor(MAX_CONVERSATIONS_CHARS / 3));
  /** Saves these chats, and gives back whether that worked and what was stored. */
  const save = (chats: Array<{ id: string; messages: ChatMessage[] }>) => {
    let text = '';
    const store = { getItem: () => text, setItem: (_: string, value: string) => void (text = value), removeItem: () => {} };
    const { ok } = saveConversations(chats.map(({ id, messages }) => ({ ...newConversation({ id, now: 1 }), messages })), store);
    return { ok, text };
  };

  /** A chat that leaves room for only half of `big`. */
  const filler = { id: 'filler', messages: [q('long', 5), a('x'.repeat(MAX_CONVERSATIONS_CHARS - 50_000), 6)] };
  const big = 'x'.repeat(100_000);

  it('never lets go of the latest version while an earlier one is on screen', () => {
    const asked = [replacing(q('Q', 10), [q('Q', 1), a('old', 2)]), a('new', 11), q('And today?', 900), a(big, 901)];
    expect(save([{ id: 'one', messages: showVersion(asked, 0, 0) }, filler])).toEqual({ ok: false, text: '' });
  });

  it('never lets go of an earlier version the chat went on in', () => {
    const asked = [replacing(q('Q', 10), [q('Q', 1), a('old', 2)]), a('new', 11)];
    const wentOn = [...showVersion(asked, 0, 0), q('Go on', 20), a(big, 21)];
    expect(save([{ id: 'one', messages: showVersion(wentOn, 0, 1) }, filler])).toEqual({ ok: false, text: '' });
  });

  it('counts what was asked in a version even when its own switcher hides it', () => {
    const asked = [replacing(q('Q1', 10), [q('Q1', 1), a('A1', 2), q('Q2', 3), a('A2', 4)]), a('A1b', 11)];
    const back = showVersion(asked, 0, 0);
    const edited = [...back.slice(0, 2), replacing(q('Q2b', 20), back.slice(2)), a(big, 21)];
    const hidden = showVersion(showVersion(edited, 2, 0), 0, 1);
    expect(save([{ id: 'one', messages: hidden }, filler])).toEqual({ ok: false, text: '' });
  });

  it('keeps the other versions in order around the one on screen', () => {
    let list = [q('Q', 1), a(big, 2)];
    for (let i = 1; i < 4; i += 1) list = [replacing(q('Q', i * 10), list), a(`A${i}`, i * 10 + 1)];
    const { ok, text } = save([{ id: 'one', messages: showVersion(list, 0, 2) }, filler]);
    const read = parseConversations(text).find((c) => c.id === 'one')!.messages;
    expect([ok, read[0]!.versions!.index]).toEqual([true, 1]);
    expect([0, 1, 2].map((to) => showVersion(read, 0, to)[1]!.content)).toEqual(['A1', 'A2', 'A3']);
  });

  it('keeps the replaced answer until the new one starts', () => {
    const asked = [replacing(q('Q', 10), [q('Q', 1), a(big, 2)])];
    expect(save([{ id: 'one', messages: asked }, filler])).toEqual({ ok: false, text: '' });
    expect(save([{ id: 'one', messages: [...asked, a('new', 11)] }, filler]).ok).toBe(true);
  });

  it('keeps the latest version when an earlier one is asked again', () => {
    const asked = [replacing(q('Q', 10), [q('Q', 1), a('old', 2)]), a('x'.repeat(MAX_VERSION_CHARS), 11)];
    const again = replacing(q('Q', 20), showVersion(asked, 0, 0));
    expect(again.versions!.others.map((version) => version[1]!.at)).toEqual([2, 11]);
  });

  it('goes by when a version was last used, not when its question was first asked', () => {
    const long = [q('First', 1), a(third, 2), q('Today', 900), a('today reply', 901)];
    const edited = [replacing(q('First, edited', 910), long), a('fresh', 911)];
    const older = [replacing(q('Other', 60), [q('Other', 50), a(third, 51)]), a('kept', 61)];
    const { ok, text } = save([{ id: 'one', messages: edited }, { id: 'two', messages: older }, { id: 'three', messages: [q('long', 5), a(third, 6)] }]);
    expect(ok).toBe(true);
    expect(text).toContain('today reply');
    expect(parseConversations(text).map((c) => [c.id, versionCount(c.messages[0])]).sort()).toEqual([['one', 2], ['three', 1], ['two', 1]]);
  });

  it('lets go of the oldest versions, in any chat, when the saved chats are full', () => {
    const asked = (id: string, at: number) => ({ id, messages: [{ ...q(`${id} now`, at + 5), versions: { index: 1, others: [[q(`${id} before`, at), a(third, at + 1)]] } }, a('reply', at + 6)] });
    const chats = [asked('newer', 200), asked('older', 100), { id: 'plain', messages: [q('plain', 300), a(third, 301)] }];
    const { ok, text } = save(chats);
    expect(ok).toBe(true);
    const saved = Object.fromEntries(parseConversations(text).map((c) => [c.id, c.messages]));
    expect([versionCount(saved.newer![0]), versionCount(saved.older![0])]).toEqual([2, 1]);
    expect(words(saved.older!)).toEqual(['older now', 'reply']);
    expect(words(saved.plain!)).toHaveLength(2);
  });

  it('survives saving, and drops what is not a version', () => {
    const saved = { ...newConversation({ id: 'one', now: 1 }), messages: [replacing(q('Q1b', 5), chat), a('A1b', 6)] };
    const read = parseConversations(JSON.stringify([saved]))[0]!;
    expect(words(showVersion(read.messages, 0, 0))).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    const broken = (versions: unknown) =>
      parseConversations(JSON.stringify([{ ...saved, messages: [{ ...q('Q', 5), versions }, { ...a('A', 6), versions: { index: 0, others: [chat] } }] }]))[0]!.messages;
    for (const bad of [null, 'x', { index: 0 }, { index: 0, others: [[], [a('no question', 1)], 'x'] }]) expect(broken(bad)[0]!.versions).toBeUndefined();
    expect(broken({ index: 99, others: [chat] })[0]!.versions!.index).toBe(1);
    // Only questions have versions.
    expect(broken(null)[1]!.versions).toBeUndefined();
  });

  it('finds pictures in earlier versions, so a restore keeps them', () => {
    const image = { id: 'img1', name: 'p.png', mime: 'image/png', w: 1, h: 1, bytes: 1 } as unknown as NonNullable<ChatMessage['images']>[number];
    const edited = [replacing(q('Q1b', 5), [q('Q1', 1, { images: [image] }), a('A1', 2)]), a('A1b', 6)];
    expect([...mediaIds(edited)]).toEqual(['img1']);
  });
});

describe('replies as text', () => {
  it('knows a stopped reply', () => {
    expect(splitStopped('First, light\n\n*(stopped)*')).toEqual({ text: 'First, light', stopped: true });
    expect(splitStopped('*(stopped)* means halted')).toEqual({ text: '*(stopped)* means halted', stopped: false });
  });

  it('reads the words aloud, not the code, citations or marks', () => {
    const reply = '# Leaves\n\n- **Green** is reflected [[cite: green light]]\n\n```js\nlet x = 1;\n```\n\n| a | b |\n| --- | --- |\n| one | two |\n\nDone.\n\n*(stopped)*';
    const said = spokenText(replySpeech(reply));
    expect(said).toContain('Green is reflected');
    expect(said).toContain('Done.');
    expect(said).not.toMatch(/let x|cite|---|\||\*|#|stopped/);
  });
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { deflateSync, strToU8 } from 'fflate';
import { applyCardEdits, extractCardFacts } from '../../src/core/facts';
import {
  decodeSharePayload,
  encodeShareItem,
  MAX_SHARE_PAYLOAD_CHARS,
  saveSharedItem,
  sharedItemHasMedia,
  validateSharedItem,
  type SharedDeck,
  type SharedItem,
  type SharedNote,
  type SharedQuiz,
  type SharedSet
} from '../../src/client/share';
import { noteStore } from '../../src/client/notes';
import { quizStore } from '../../src/client/quizzes';
import { deckStore } from '../../src/client/decks';

const SET: SharedSet = {
  kind: 'set',
  sourceMarkdown: '# Café 🧪\n\n- **Chlorophyll**: absorbs sunlight\n- Math: $$E = mc^2$$\n- Code: `print("héllo")`\n\n```ts\nconst x = 1;\n```',
  difficulty: 45,
  overrides: { include: [{ range: { start: 10, end: 20 } }] }
};

const NOTE: SharedNote = {
  kind: 'note',
  title: 'Révision — 日本語',
  body: 'Résumé with **bold**, a [link](https://example.com) and <script>alert(1)</script> as plain text.\n\n$$\\frac{1}{2}$$'
};

const QUIZ: SharedQuiz = {
  kind: 'quiz',
  title: 'Check 🧠',
  questions: [
    { prompt: 'What is $$2+2$$?\n\n```\ncode\n```', choices: ['3', '4', '5'], answer: 1, why: 'It just is.' },
    { prompt: 'Sky colour?', choices: ['Blue', 'Green'], answer: 0, why: '' }
  ]
};

const DECK: SharedDeck = {
  kind: 'deck',
  title: 'Cells',
  theme: 'forest',
  slides: [
    { layout: 'title', title: 'Cells', subtitle: 'The basics', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' },
    { layout: 'points', title: 'Parts', subtitle: '', points: ['Nucleus holds DNA 🧬'], body: '', quote: '', by: '', big: '', visual: '', notes: 'Point at it.' }
  ]
};

/** Test-local copy of the wire envelope, for payloads encodeShareItem would refuse to make. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function craft(payloadObject: unknown): string {
  const bytes = strToU8(JSON.stringify(payloadObject));
  const deflated = deflateSync(bytes, { level: 9 });
  const envelope = new Uint8Array(4 + deflated.length);
  const check = crc32(bytes);
  envelope.set([(check >>> 24) & 0xff, (check >>> 16) & 0xff, (check >>> 8) & 0xff, check & 0xff]);
  envelope.set(deflated, 4);
  let binary = '';
  for (const byte of envelope) binary += String.fromCharCode(byte);
  const body = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return `v1.${body}`;
}

beforeEach(() => {
  localStorage.clear();
});

describe('share links', () => {
  it('round-trips every kind, emoji, math and code included', () => {
    for (const item of [SET, NOTE, QUIZ, DECK]) {
      const encoded = encodeShareItem(item, 'http://localhost:5173');
      expect(encoded.ok, item.kind).toBe(true);
      if (!encoded.ok) continue;
      expect(encoded.payload).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
      expect(encoded.url).toBe(`http://localhost:5173#/shared/${encoded.payload}`);
      expect(decodeSharePayload(encoded.payload)).toEqual({ ok: true, item });
    }
  });

  it('round-trips imported card edits at their 1000-code-point limit', () => {
    const pair = { term: 'Long definition', definition: 'a'.repeat(999) + '𠮷' };
    const item: SharedSet = { ...SET, cardEdits: { added: [pair] } };
    const encoded = encodeShareItem(item, '');
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw new Error(encoded.message);
    expect(decodeSharePayload(encoded.payload)).toEqual({ ok: true, item });
    expect(encodeShareItem({ ...item, cardEdits: { added: [{ ...pair, definition: pair.definition + 'a' }] } }, '').ok).toBe(false);
  });

  it('round-trips only the card edits in copied sets and warns about local pictures in edit text', () => {
    const item: SharedSet = { ...SET, cardEdits: {
      added: [{ term: 'Révision', definition: 'Edited text ![Diagram](media:abcd1234)' }],
      changed: { card_0123456789abcdef: { term: 'Definition', definition: 'Corrected' } },
      deleted: ['card_fedcba9876543210'],
      decoys: [{ term: 'Catabolism', wrong: ['Anabolism', 'Metabolism'] }],
      topics: [{ term: 'Catabolism', topic: 'Kinds of metabolism' }]
    } };
    const encoded = encodeShareItem(item, '');
    if (!encoded.ok) throw new Error(encoded.message);
    expect(decodeSharePayload(encoded.payload)).toEqual({ ok: true, item });
    expect(sharedItemHasMedia(item)).toBe(true);
  });

  it('shares a set too big for a link with its decoys without them', () => {
    let seed = 1;
    const word = () => Array.from({ length: 48 }, () => String.fromCharCode(97 + ((seed = (seed * 48271) % 2147483647) % 26))).join('');
    const decoys = Array.from({ length: 200 }, (_, i) => ({ term: `Term ${i}`, wrong: Array.from({ length: 6 }, word) }));
    const cardEdits = { added: [{ term: 'Thylakoid', definition: 'Membranous compartment' }] };
    const encoded = encodeShareItem({ ...SET, cardEdits: { ...cardEdits, decoys } }, '');
    if (!encoded.ok) throw new Error(encoded.message);
    expect(decodeSharePayload(encoded.payload)).toEqual({ ok: true, item: { ...SET, cardEdits } });
  });

  it('keeps the exact study cards that came from edits even when Markdown cannot generate them', () => {
    const sourceMarkdown =
      '# Photosynthesis set\n\n- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy\n- **Oxygen**: released from water';
    const { cards } = extractCardFacts(sourceMarkdown);
    const edited = cards.find((card) => card.term === 'Chlorophyll')!;
    const removed = cards.find((card) => card.term === 'Oxygen')!;
    const cardEdits = {
      changed: { [edited.id]: { term: 'Chlorophyll', definition: 'Corrected study text' } },
      deleted: [removed.id],
      added: [{ term: 'Thylakoid', definition: 'Membranous compartment' }]
    };
    const copy = (item: SharedSet) => {
      const encoded = encodeShareItem(item, '');
      if (!encoded.ok) throw new Error(encoded.message);
      const decoded = decodeSharePayload(encoded.payload);
      if (!decoded.ok || decoded.item.kind !== 'set') throw new Error('Missing shared set');
      return applyCardEdits(extractCardFacts(decoded.item.sourceMarkdown).cards, decoded.item.cardEdits)
        .map(({ term, definition }) => ({ term, definition }));
    };
    // A previously issued notes-only link re-extracts the old definitions.
    expect(copy({ kind: 'set', sourceMarkdown, difficulty: 45 })).toContainEqual({ term: 'Oxygen', definition: 'released from water' });
    expect(copy({ kind: 'set', sourceMarkdown, difficulty: 45, cardEdits })).toEqual([
      { term: 'Chlorophyll', definition: 'Corrected study text' },
      { term: 'Glucose', definition: 'stores energy' },
      { term: 'Thylakoid', definition: 'Membranous compartment' }
    ]);
    // Import-only sets can need edits for pairs the generated notes cannot express.
    expect(copy({ kind: 'set', sourceMarkdown: '# Imported cards', difficulty: 45, cardEdits: { added: cardEdits.added } }))
      .toEqual(cardEdits.added);
  });

  it('rejects malformed card edits as a whole rather than silently dropping them', () => {
    for (const cardEdits of [
      { changed: { '__proto__': {}, constructor: { term: 'x', definition: 'y' } } },
      { deleted: ['wrong'] },
      { added: [{ term: 'x', definition: 'x'.repeat(1001) }] },
      { added: [{ term: 'x', definition: 'y', starred: true }] },
      { attempts: [] }
    ]) expect(decodeSharePayload(craft({ v: 1, ...SET, cardEdits }))).toMatchObject({ ok: false, problem: 'invalid-content' });
  });

  it('keeps raw HTML as inert text', () => {
    const encoded = encodeShareItem(NOTE, '');
    expect(encoded.ok).toBe(true);
    const decoded = encoded.ok ? decodeSharePayload(encoded.payload) : null;
    expect(decoded?.ok && decoded.item.kind === 'note' ? decoded.item.body : '').toContain('<script>alert(1)</script>');
  });

  it('refuses a tampered or truncated payload', () => {
    const encoded = encodeShareItem(SET, '');
    if (!encoded.ok) throw new Error('encode failed');
    const at = Math.floor(encoded.payload.length / 2);
    const flipped = `${encoded.payload.slice(0, at)}${encoded.payload[at] === 'A' ? 'B' : 'A'}${encoded.payload.slice(at + 1)}`;
    expect(decodeSharePayload(flipped).ok).toBe(false);
    expect(decodeSharePayload(encoded.payload.slice(0, -6)).ok).toBe(false);
    expect(decodeSharePayload('v1.not-base64!!').ok).toBe(false);
    expect(decodeSharePayload('').ok).toBe(false);
  });

  it('refuses unknown versions with a friendly message', () => {
    const encoded = encodeShareItem(NOTE, '');
    if (!encoded.ok) throw new Error('encode failed');
    const future = decodeSharePayload(encoded.payload.replace(/^v1\./, 'v2.'));
    expect(future).toEqual({
      ok: false,
      problem: 'invalid-version',
      message: expect.stringContaining('different version')
    });
    expect(decodeSharePayload('v99.abc').ok).toBe(false);
  });

  it('refuses oversize payloads both ways', () => {
    // Varied pseudo-random words: repetitive text would compress under the limit.
    let seed = 123456789;
    const word = () => {
      let out = '';
      for (let i = 0; i < 8; i += 1) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        out += String.fromCharCode(97 + (seed % 26));
      }
      return out;
    };
    const big: SharedItem = { kind: 'note', title: 'Big', body: Array.from({ length: 6000 }, word).join(' ') };
    const encoded = encodeShareItem(big, '');
    expect(encoded.ok).toBe(false);
    expect(!encoded.ok && encoded.problem).toBe('too-long');
    expect(decodeSharePayload(`v1.${'A'.repeat(MAX_SHARE_PAYLOAD_CHARS)}`)).toMatchObject({ ok: false, problem: 'too-long' });
  });

  it('aborts a deflate bomb incrementally once expanded output crosses the 8 MB limit', () => {
    // 16 MB of zeros compresses to ~16 KB (~22k base64url chars), fitting inside the
    // 32,000-char URL limit while expanding past the 8 MB decoded ceiling.
    const raw = new Uint8Array(16 * 1024 * 1024);
    const deflated = deflateSync(raw, { level: 9 });
    const envelope = new Uint8Array(4 + deflated.length);
    envelope.set(deflated, 4);
    let binary = '';
    for (let at = 0; at < envelope.length; at += 0x8000) {
      binary += String.fromCharCode(...envelope.subarray(at, at + 0x8000));
    }
    const payload = `v1.${btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
    expect(payload.length).toBeLessThan(MAX_SHARE_PAYLOAD_CHARS);
    expect(decodeSharePayload(payload)).toMatchObject({ ok: false, problem: 'too-long' });
  });

  it('validates content strictly, with the stores’ own limits', () => {
    // A well-formed envelope carrying invalid content is refused on open.
    expect(decodeSharePayload(craft({ v: 1, kind: 'quiz', title: 'x', questions: [{ prompt: 'q', choices: ['a', 'b'], answer: 5, why: '' }] }))).toMatchObject({
      ok: false,
      problem: 'invalid-content'
    });
    expect(decodeSharePayload(craft({ v: 1, kind: 'note', title: 'x', body: 'y', progress: { secret: true } }))).toMatchObject({
      ok: false,
      problem: 'invalid-content'
    });
    expect(validateSharedItem({ v: 1, kind: 'set', sourceMarkdown: '  ', difficulty: 45 })).toBeNull();
    expect(validateSharedItem({ v: 1, kind: 'set', sourceMarkdown: 'text', difficulty: 450 })).toBeNull();
    expect(validateSharedItem({ v: 1, kind: 'set', sourceMarkdown: 'text', difficulty: 45, overrides: { include: [{ range: { start: 3, end: 99 } }] } })).toBeNull();
    expect(validateSharedItem({ v: 1, kind: 'quiz', title: 't', questions: Array.from({ length: 101 }, () => ({ prompt: 'q', choices: ['a', 'b'], answer: 0, why: '' })) })).toBeNull();
    expect(validateSharedItem({ v: 1, kind: 'deck', title: 't', theme: 'nope', slides: DECK.slides })).toBeNull();
    expect(validateSharedItem({ v: 1, kind: 'note', title: 'x'.repeat(121), body: 'y' })).toBeNull();
    // Encode refuses the same shapes instead of minting an unopenable link.
    const bad = { ...QUIZ, questions: [{ prompt: 'q', choices: ['only'], answer: 0, why: '' }] } as SharedItem;
    expect(encodeShareItem(bad, '').ok).toBe(false);
  });

  it('shares a deck mid-edit: an empty new slide and empty bullets are dropped, as on reload', () => {
    const blank = { layout: 'points', title: '', subtitle: '', points: [''], body: '', quote: '', by: '', big: '', visual: '', notes: '' } as const;
    const first = DECK.slides[1]!;
    const editing: SharedDeck = { ...DECK, slides: [...DECK.slides.slice(0, 1), { ...first, points: [...first.points, '  '] }, { ...blank, points: [''] }] };
    const made = encodeShareItem(editing, 'https://example.test/');
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const opened = decodeSharePayload(made.payload);
    expect(opened.ok && opened.item.kind === 'deck' && opened.item.slides).toEqual(DECK.slides);
    // Only empty slides: nothing to share.
    expect(validateSharedItem({ v: 1, kind: 'deck', title: 't', theme: DECK.theme, slides: [blank] })).toBeNull();
  });

  it('spots device pictures a link cannot carry', () => {
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '![alt](media:abc12345)' })).toBe(true);
    expect(sharedItemHasMedia(NOTE)).toBe(false);
    expect(sharedItemHasMedia({ ...QUIZ, questions: [{ prompt: '![a](media:zz9999zz)', choices: ['a', 'b'], answer: 0, why: '' }] })).toBe(true);
    // Prose naming an id is not a picture: it survives the trip intact (#9).
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'write media:abc12345 in your notes' })).toBe(false);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'the id media:abc12345#200,300 is mentioned' })).toBe(false);
    // An occlusion reference is a real image reference.
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '![occlusion](media:abc12345#10,20,30,40)' })).toBe(true);
  });

  it('ignores picture syntax shown as code, and spots titled references (W3-11)', () => {
    // Fenced and indented code blocks only show the syntax.
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'Example:\n\n```\n![x](media:abc12345)\n```\n' })).toBe(false);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'Example:\n\n```md\n![x](media:abc12345)\n```\n\ndone' })).toBe(false);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'shown as text:\n\n    ![x](media:abc12345)\n' })).toBe(false);
    // An inline code span is prose, not a picture.
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: 'type `![x](media:abc12345)` inline' })).toBe(false);
    // A real reference after the code example still warns.
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '```\n![x](media:abc12345)\n```\n\n![y](media:def67890)' })).toBe(true);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '`![x](media:abc12345)` then ![y](media:def67890)' })).toBe(true);
    // The optional Markdown title after the reference is still a picture.
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '![x](media:abc12345 "caption")' })).toBe(true);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: "![x](media:abc12345 'caption')" })).toBe(true);
    expect(sharedItemHasMedia({ kind: 'note', title: 't', body: '![x](media:abc12345#10,20,30,40 "caption")' })).toBe(true);
    // Prose mentions in quizzes and decks are not pictures either.
    expect(sharedItemHasMedia({ ...QUIZ, questions: [{ prompt: 'what does media:abc12345 mean?', choices: ['a', 'b'], answer: 0, why: '' }] })).toBe(false);
    expect(sharedItemHasMedia({ ...DECK, slides: [{ ...DECK.slides[0]!, notes: 'see media:abc12345 in the file' }] })).toBe(false);
  });

  it('saves shared notes, quizzes and decks as new copies with fresh ids', () => {
    const first = saveSharedItem(NOTE);
    const second = saveSharedItem(NOTE);
    expect(first?.kind).toBe('note');
    expect(second?.id).not.toBe(first?.id);
    expect(noteStore.get(first!.id)).toMatchObject({ title: NOTE.title, body: NOTE.body, folderId: null });

    const savedQuiz = saveSharedItem(QUIZ);
    expect(savedQuiz?.kind).toBe('quiz');
    expect(quizStore.get(savedQuiz!.id)).toMatchObject({ title: 'Check 🧠', folderId: null, best: null, last: null });
    expect(quizStore.get(savedQuiz!.id)?.questions).toEqual(QUIZ.questions);

    const savedDeck = saveSharedItem(DECK);
    expect(savedDeck?.kind).toBe('deck');
    expect(deckStore.get(savedDeck!.id)).toMatchObject({ title: 'Cells', theme: 'forest', folderId: null });
    expect(deckStore.get(savedDeck!.id)?.slides).toHaveLength(2);
  });
});

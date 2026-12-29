/**
 * Share by link (#291, first step): a set, note, quiz or presentation carried
 * inside the URL fragment (`#/shared/<payload>`), so it never reaches a
 * server and needs no account. The payload is untrusted on the way back in:
 * it is decoded only after strict validation against the same limits the
 * library stores use, and saved copies always get fresh ids.
 *
 * Format v1: `v1.<base64url(crc32-be || deflate(utf8(json)))>`.
 * The payload is capped at 32,000 characters: well under every browser's
 * URL limit, and short enough to survive being pasted through chat and mail
 * clients that truncate longer links. Bigger items use the file exports.
 * fflate is imported here, and this module is only reached through lazy
 * chunks (the share dialog and the shared-link page), so the first screen
 * never pays for it.
 */

import { deflateSync, Inflate, strFromU8, strToU8 } from 'fflate';
import { decoysOf } from '../core/card-decoys';
import { topicsOf } from '../core/card-topics';
import { MAX_CARDS, type CardEdits } from '../core/card-model';
import type { ManualOverrides } from '../core/types';
import { newId } from './collection';
import { DECK_LAYOUTS, DECK_MAX_POINTS, DECK_SLIDE_CAPS, DECK_THEMES, MAX_DECK_SLIDES, deckStore, parseDeck, parseDeckSlide } from './decks';
import { MAX_NOTE_TITLE, noteStore, parseNote } from './notes';
import { MAX_CHOICE, MAX_PROMPT, MAX_QUESTIONS, MAX_WHY, allDifferent, parseQuiz, quizStore, type QuizQuestion } from './quizzes';
import { MEDIA_TITLE_PATTERN } from './media';
import { MAX_SOURCE_BYTES, byteLength } from './readNotes';
import type { Slide, Theme } from './visuals/artifacts/design';

export const SHARE_VERSION = 1;
/** Longest share payload segment accepted, in characters (see the header). */
export const MAX_SHARE_PAYLOAD_CHARS = 32_000;
const MAX_INFLATED_BYTES = 8 * 1024 * 1024;
/** The note body box's paste guard (`NotePage`), mirrored here for decoding. */
const MAX_NOTE_BODY_CHARS = 1_000_000;
const MAX_SET_OVERRIDES = 200;
const MAX_ITEM_TITLE = 120;

export type SharedSet = { kind: 'set'; sourceMarkdown: string; difficulty: number; overrides?: ManualOverrides; cardEdits?: CardEdits };
export type SharedNote = { kind: 'note'; title: string; body: string };
export type SharedQuiz = { kind: 'quiz'; title: string; questions: QuizQuestion[] };
export type SharedDeck = { kind: 'deck'; title: string; theme: Theme; slides: Slide[] };
export type SharedItem = SharedSet | SharedNote | SharedQuiz | SharedDeck;
/** Items a page can hand to the share dialog: exactly what a link carries. */
export type ShareableItem = SharedItem;

export const SHARE_KIND_LABEL: Record<SharedItem['kind'], string> = { set: 'set', note: 'note', quiz: 'quiz', deck: 'presentation' };

export type ShareProblem = 'invalid-version' | 'too-long' | 'corrupt' | 'invalid-content';

export function shareProblemMessage(problem: ShareProblem): string {
  switch (problem) {
    case 'invalid-version':
      return 'This link was made by a different version of BlankLearn, so this copy can’t open it. Update BlankLearn and try again.';
    case 'too-long':
      return 'This link is too long to open safely. Ask the sender for a file export instead.';
    case 'corrupt':
      return 'This link looks damaged or incomplete. Ask the sender to copy it again.';
    case 'invalid-content':
      return 'This link doesn’t contain a valid set, note, quiz or presentation.';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (obj: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(obj).every((k) => keys.includes(k));
/** A string no longer than `max`, or null (lengths counted untrimmed, like the stores' caps). */
const strWithin = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);

function validOverrides(value: unknown, sourceLength: number): ManualOverrides | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !onlyKeys(value, ['include', 'exclude'])) return null;
  const list = (v: unknown): ManualOverrides['include'] | null => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > MAX_SET_OVERRIDES) return null;
    const out: NonNullable<ManualOverrides['include']> = [];
    for (const entry of v) {
      if (!isRecord(entry) || !onlyKeys(entry, ['range']) || !isRecord(entry.range) || !onlyKeys(entry.range, ['start', 'end'])) return null;
      const { start, end } = entry.range;
      if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 0 || (end as number) <= (start as number) || (end as number) > sourceLength) return null;
      out.push({ range: { start: start as number, end: end as number } });
    }
    return out;
  };
  const include = list(value.include);
  const exclude = list(value.exclude);
  if (include === null || exclude === null) return null;
  return { ...(include?.length ? { include } : {}), ...(exclude?.length ? { exclude } : {}) };
}

// Card text and ids only: no attempts, stars, selections, or device media blobs.
function validCardEdits(value: unknown): CardEdits | null {
  if (!isRecord(value) || !onlyKeys(value, ['added', 'changed', 'deleted', 'decoys', 'topics'])) return null;
  const cardId = /^card_[0-9a-f]{16}$/;
  const pair = (raw: unknown) => {
    if (!isRecord(raw) || !onlyKeys(raw, ['term', 'definition'])) return null;
    // Match imported/stored card edits: 1,000 Unicode code points, not UTF-16 units.
    const term = strWithin(raw.term, 2000);
    const definition = strWithin(raw.definition, 2000);
    return term?.trim() && definition?.trim() && [...term].length <= 1000 && [...definition].length <= 1000
      ? { term, definition }
      : null;
  };
  const out: CardEdits = {};
  if (value.added !== undefined) {
    if (!Array.isArray(value.added) || value.added.length > MAX_CARDS) return null;
    const rows = value.added.map(pair);
    if (rows.some((row) => row === null)) return null;
    const added = rows.filter((row) => row !== null);
    if (added.length) out.added = added;
  }
  if (value.changed !== undefined) {
    if (!isRecord(value.changed)) return null;
    const rows = Object.entries(value.changed);
    if (rows.length > 1000) return null;
    const changed: NonNullable<CardEdits['changed']> = {};
    for (const [id, raw] of rows) {
      const row = pair(raw);
      if (!cardId.test(id) || !row) return null;
      changed[id] = row;
    }
    if (rows.length) out.changed = changed;
  }
  if (value.deleted !== undefined) {
    if (!Array.isArray(value.deleted) || value.deleted.length > 1000 ||
        !value.deleted.every((id): id is string => typeof id === 'string' && cardId.test(id))) return null;
    if (value.deleted.length) out.deleted = [...value.deleted];
  }
  const decoys = decoysOf(value.decoys);
  if (decoys.length) out.decoys = decoys;
  const topics = topicsOf(value.topics);
  if (topics.length) out.topics = topics;
  return out;
}

function validQuestions(value: unknown): QuizQuestion[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_QUESTIONS) return null;
  const out: QuizQuestion[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !onlyKeys(raw, ['prompt', 'choices', 'answer', 'why'])) return null;
    const promptRaw = strWithin(raw.prompt, MAX_PROMPT);
    const whyRaw = raw.why === undefined ? '' : strWithin(raw.why, MAX_WHY);
    if (promptRaw === null || whyRaw === null) return null;
    const prompt = promptRaw.trim();
    if (!prompt || !Array.isArray(raw.choices) || raw.choices.length < 2 || raw.choices.length > 6) return null;
    const choices: string[] = [];
    for (const choice of raw.choices) {
      const text = strWithin(choice, MAX_CHOICE)?.trim() ?? '';
      if (!text) return null;
      choices.push(text);
    }
    if (!allDifferent(choices)) return null;
    if (!Number.isInteger(raw.answer) || (raw.answer as number) < 0 || (raw.answer as number) >= choices.length) return null;
    out.push({ prompt, choices, answer: raw.answer as number, why: whyRaw.trim() });
  }
  return out;
}

function validSlides(value: unknown): Slide[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_DECK_SLIDES) return null;
  const caps = DECK_SLIDE_CAPS;
  const out: Slide[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !onlyKeys(raw, ['layout', 'title', 'subtitle', 'points', 'body', 'quote', 'by', 'big', 'visual', 'notes'])) return null;
    if (typeof raw.layout !== 'string' || !(DECK_LAYOUTS as readonly string[]).includes(raw.layout)) return null;
    const title = strWithin(raw.title, caps.title);
    const subtitle = strWithin(raw.subtitle, caps.subtitle);
    const body = strWithin(raw.body, caps.body);
    const quote = strWithin(raw.quote, caps.quote);
    const by = strWithin(raw.by, caps.by);
    const big = strWithin(raw.big, caps.big);
    const visual = strWithin(raw.visual, caps.visual);
    const notes = strWithin(raw.notes, caps.notes);
    if (title === null || subtitle === null || body === null || quote === null || by === null || big === null || visual === null || notes === null) return null;
    if (!Array.isArray(raw.points) || raw.points.length > DECK_MAX_POINTS) return null;
    const points: string[] = [];
    for (const point of raw.points) {
      const text = strWithin(point, caps.point);
      if (text === null) return null;
      // An empty bullet (the editor makes one on Return) is dropped, as the deck store does on load.
      if (text.trim()) points.push(text.trim());
    }
    // A slide that shows nothing (just added, not yet typed on) is dropped, as the deck store does on load.
    const slide = parseDeckSlide({ layout: raw.layout, title, subtitle, points, body, quote, by, big, visual, notes });
    if (slide) out.push(slide);
  }
  return out.length ? out : null;
}

/** One decoded payload object, strictly checked, or null. Shared by encode (our own items) and decode (anyone's). */
export function validateSharedItem(value: unknown): SharedItem | null {
  if (!isRecord(value) || value.v !== SHARE_VERSION) return null;
  switch (value.kind) {
    case 'set': {
      if (!onlyKeys(value, ['v', 'kind', 'sourceMarkdown', 'difficulty', 'overrides', 'cardEdits'])) return null;
      const sourceMarkdown = strWithin(value.sourceMarkdown, Number.MAX_SAFE_INTEGER);
      if (sourceMarkdown === null || !sourceMarkdown.trim() || byteLength(sourceMarkdown) > MAX_SOURCE_BYTES) return null;
      if (typeof value.difficulty !== 'number' || !Number.isFinite(value.difficulty) || value.difficulty < 0 || value.difficulty > 100) return null;
      const overrides = validOverrides(value.overrides, sourceMarkdown.length);
      const cardEdits = value.cardEdits === undefined ? {} : validCardEdits(value.cardEdits);
      if (overrides === null || cardEdits === null) return null;
      return {
        kind: 'set',
        sourceMarkdown,
        difficulty: Math.round(value.difficulty),
        ...(Object.keys(cardEdits).length ? { cardEdits } : {}),
        ...(overrides && (overrides.include?.length || overrides.exclude?.length) ? { overrides } : {})
      };
    }
    case 'note': {
      if (!onlyKeys(value, ['v', 'kind', 'title', 'body'])) return null;
      const title = strWithin(value.title, MAX_NOTE_TITLE);
      const body = strWithin(value.body, MAX_NOTE_BODY_CHARS);
      return title !== null && body !== null ? { kind: 'note', title, body } : null;
    }
    case 'quiz': {
      if (!onlyKeys(value, ['v', 'kind', 'title', 'questions'])) return null;
      const title = strWithin(value.title, MAX_ITEM_TITLE);
      const questions = title !== null ? validQuestions(value.questions) : null;
      return title !== null && questions ? { kind: 'quiz', title, questions } : null;
    }
    case 'deck': {
      if (!onlyKeys(value, ['v', 'kind', 'title', 'theme', 'slides'])) return null;
      const title = strWithin(value.title, DECK_SLIDE_CAPS.title);
      if (title === null || typeof value.theme !== 'string' || !(DECK_THEMES as readonly string[]).includes(value.theme)) return null;
      const slides = validSlides(value.slides);
      return slides ? { kind: 'deck', title, theme: value.theme as Theme, slides } : null;
    }
    default:
      return null;
  }
}

/** CRC-32 (IEEE) of the plain bytes, so one flipped character anywhere in a payload is caught. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function base64UrlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const padded = text.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

export type ShareEncodeResult =
  | { ok: true; payload: string; url: string }
  | { ok: false; problem: 'too-long' | 'invalid-content'; message: string };

function defaultBaseUrl(): string {
  return typeof location === 'undefined' ? '' : `${location.origin}${location.pathname}`;
}

/** Turn one library item into a share link. The item is validated first, so a link that is made always opens. */
export function encodeShareItem(item: ShareableItem, baseUrl: string = defaultBaseUrl()): ShareEncodeResult {
  const { kind, ...rest } = item;
  const checked = validateSharedItem({ v: SHARE_VERSION, kind, ...rest });
  if (!checked) {
    return { ok: false, problem: 'invalid-content', message: 'This doesn’t fit the limits for a share link. Use a file export instead.' };
  }
  const bytes = strToU8(JSON.stringify({ v: SHARE_VERSION, ...checked }));
  const deflated = deflateSync(bytes, { level: 9 });
  const envelope = new Uint8Array(4 + deflated.length);
  const check = crc32(bytes) >>> 0;
  envelope.set([check >>> 24, (check >>> 16) & 0xff, (check >>> 8) & 0xff, check & 0xff]);
  envelope.set(deflated, 4);
  const payload = `v${SHARE_VERSION}.${base64UrlEncode(envelope)}`;
  if (payload.length > MAX_SHARE_PAYLOAD_CHARS) {
    // Decoys only make games harder: a set too big with them is shared without.
    if (item.kind === 'set' && item.cardEdits?.decoys) {
      const { decoys: _decoys, ...cardEdits } = item.cardEdits;
      return encodeShareItem({ ...item, cardEdits }, baseUrl);
    }
    return {
      ok: false,
      problem: 'too-long',
      message: `Too large for a link: this ${SHARE_KIND_LABEL[checked.kind]} needs about ${Math.ceil(payload.length / 1024)} KB of link text, and links stop at ${Math.round(MAX_SHARE_PAYLOAD_CHARS / 1024)} KB. Use a file export instead.`
    };
  }
  return { ok: true, payload, url: `${baseUrl.replace(/\/$/, '')}#/shared/${payload}` };
}

export type ShareDecodeResult = { ok: true; item: SharedItem } | { ok: false; problem: ShareProblem; message: string };

const fail = (problem: ShareProblem): ShareDecodeResult => ({ ok: false, problem, message: shareProblemMessage(problem) });

const INFLATE_SLICE_BYTES = 256;

/**
 * Inflate a raw DEFLATE stream in small compressed slices so a zip bomb aborts
 * as soon as output crosses `maxBytes`, before allocating the whole expansion.
 */
function boundedInflate(compressed: Uint8Array, maxBytes: number): Uint8Array | 'too-long' | 'corrupt' {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  let finished = false;
  const inflater = new Inflate((data, final) => {
    total += data.length;
    if (total > maxBytes) {
      exceeded = true;
      throw new Error('too-long');
    }
    if (data.length) chunks.push(data);
    if (final) finished = true;
  });
  try {
    for (let at = 0; at < compressed.length; at += INFLATE_SLICE_BYTES) {
      const end = Math.min(at + INFLATE_SLICE_BYTES, compressed.length);
      inflater.push(compressed.subarray(at, end), end >= compressed.length);
    }
  } catch {
    return exceeded ? 'too-long' : 'corrupt';
  }
  if (!finished) return 'corrupt';
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Open a share payload from a link. Anything malformed, tampered with, oversized or from another version is refused with a plain message. */
export function decodeSharePayload(payload: string): ShareDecodeResult {
  if (typeof payload !== 'string' || !payload) return fail('corrupt');
  const version = /^v(\d+)\.([\s\S]*)$/.exec(payload);
  if (!version) return fail('corrupt');
  if (Number(version[1]) !== SHARE_VERSION) return fail('invalid-version');
  if (payload.length > MAX_SHARE_PAYLOAD_CHARS) return fail('too-long');
  const envelope = base64UrlDecode(version[2] as string);
  if (!envelope || envelope.length < 5) return fail('corrupt');
  const check = ((envelope[0]! << 24) | (envelope[1]! << 16) | (envelope[2]! << 8) | envelope[3]!) >>> 0;
  const inflated = boundedInflate(envelope.subarray(4), MAX_INFLATED_BYTES);
  if (inflated === 'too-long' || inflated === 'corrupt') return fail(inflated);
  if ((crc32(inflated) >>> 0) !== check) return fail('corrupt');
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(inflated));
  } catch {
    return fail('corrupt');
  }
  const item = validateSharedItem(parsed);
  return item ? { ok: true, item } : fail('invalid-content');
}

/**
 * Whether the item's text points at pictures stored on this device, which a
 * link cannot carry. Only a real Markdown image reference counts — the same
 * shape the media store resolves (`mediaIdsIn`) — so prose that merely
 * names an id (`write media:abc12345 in your notes`) keeps its text intact
 * on import and must not raise the warning (#9).
 */
export function sharedItemHasMedia(item: SharedItem): boolean {
  const pattern = new RegExp(`!\\[[^\\]]*\\]\\(media:[a-z0-9]{6,24}(?:#[^)\\s]+)?${MEDIA_TITLE_PATTERN}\\)`);
  const has = (text: string): boolean => pattern.test(withoutCode(text));
  switch (item.kind) {
    case 'set':
      return has(item.sourceMarkdown) ||
        [...(item.cardEdits?.added ?? []), ...Object.values(item.cardEdits?.changed ?? {})].some(({ term, definition }) => has(term) || has(definition));
    case 'note':
      return has(item.body);
    case 'quiz':
      return item.questions.some((q) => has(q.prompt) || q.choices.some(has) || has(q.why));
    case 'deck':
      return item.slides.some((s) => [s.title, s.subtitle, s.body, s.quote, s.by, s.visual, s.notes, ...s.points].some(has));
  }
}

/**
 * The text with code regions blanked (W3-11): fenced blocks (backtick or
 * tilde, closed or running to the end), indented code lines, and inline
 * code spans. A media reference shown as code is documentation, not a
 * picture the link would lose, so it must not raise the warning — while a
 * titled reference (`![x](media:id "title")`) still counts, matching the
 * title form the media store patterns take.
 */
function withoutCode(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (fence) {
      const run = /^(`+|~+)\s*$/.exec(trimmed)?.[1];
      if (run && run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (open) {
      fence = open;
      continue;
    }
    if (/^(?: {4,}|\t)/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n').replace(/(`{2,})[\s\S]*?\1/g, ' ').replace(/`[^`]*`/g, ' ');
}

/**
 * Save a shared note, quiz or presentation into the library under a fresh
 * id. Sets are saved by the app instead (it owns the sets list); nothing
 * here ever overwrites an existing item.
 */
export function saveSharedItem(item: Exclude<SharedItem, SharedSet>): { kind: 'note' | 'quiz' | 'deck'; id: string } | null {
  const now = Date.now();
  if (item.kind === 'note') {
    const note = parseNote({ id: newId(now), title: item.title, body: item.body, folderId: null, createdAt: now, updatedAt: now, setId: null });
    if (!note) return null;
    noteStore.put(note);
    return { kind: 'note', id: note.id };
  }
  if (item.kind === 'quiz') {
    const quiz = parseQuiz({ id: newId(now), title: item.title, folderId: null, questions: item.questions, createdAt: now, updatedAt: now, best: null, last: null, review: {} });
    if (!quiz) return null;
    quizStore.put(quiz);
    return { kind: 'quiz', id: quiz.id };
  }
  const deck = parseDeck({ id: newId(now), title: item.title, theme: item.theme, slides: item.slides, folderId: null, createdAt: now, updatedAt: now });
  if (!deck) return null;
  deckStore.put(deck);
  return { kind: 'deck', id: deck.id };
}

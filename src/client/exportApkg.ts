/**
 * Export flashcards as an Anki `.apkg` package, built entirely in the
 * browser. An `.apkg` is a zip holding `collection.anki2` (a SQLite
 * database), a `media` JSON map and any card images it names; Anki upgrades the schema-11 database
 * written here on import. sql.js (SQLite compiled to WebAssembly) writes
 * the database and fflate zips it — both are loaded only when the learner
 * asks for an .apkg, so the first screen never downloads them.
 *
 * The cards are the learner's own (the same pairs flashcards already show
 * both sides of), so answers travel with them by the learner's choice.
 * Given the same cards, deck name and `nowMs`, the bytes are identical:
 * ids, guids and zip timestamps all derive from those inputs.
 *
 * Dependencies are pinned in package.json: sql.js 1.14.0 (published
 * 2026-02-12) and fflate 0.8.3 (published 2026-05-16).
 */
import { zipSync } from 'fflate';
// The default build, not the package's "browser" one: in sql.js 1.14.0 the
// browser build binds every parameter as NULL, so each insert failed.
import initSqlJs, { type SqlJsStatic } from 'sql.js/dist/sql-wasm.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { CLOZE_GAP } from '../core/facts';
import { fileStem } from './cardNotes';
import { downloadBytesFile } from './exportAnki';
import { keepMoney } from './mathText';
import { mediaDataUrl, parseMediaReference, type MediaReference } from './media';

export type ApkgCard = { term: string; definition: string };

/** Anki's built-in Basic note type id, fixed so re-exports reuse one model. */
export const BASIC_MODEL_ID = 1607392319;
export const APKG_TAG = 'BlankLearn';

/* ── Small deterministic helpers ───────────────────────────────────── */

/** SHA-1 of the UTF-8 bytes, as lowercase hex. Anki's note checksum is its first four bytes. */
export function sha1Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const bitLength = data.length * 8;
  const paddedLength = (((data.length + 9 + 63) >> 6) << 6) || 64;
  const buf = new Uint8Array(paddedLength);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  for (let chunk = 0; chunk < paddedLength; chunk += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getInt32(chunk + i * 4);
    for (let i = 16; i < 80; i += 1) w[i] = rotl((w[i - 3] as number) ^ (w[i - 8] as number) ^ (w[i - 14] as number) ^ (w[i - 16] as number), 1);
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const tmp = (rotl(a, 5) + f + e + k + (w[i] as number)) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = tmp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h0) + hex(h1) + hex(h2) + hex(h3) + hex(h4);
}

/** Anki's `csum`: the first four SHA-1 bytes of the sort field, unsigned. */
export function ankiCsum(sortField: string): number {
  return parseInt(sha1Hex(sortField).slice(0, 8), 16);
}

/** cyrb53: a small deterministic 53-bit string hash. */
function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A stable note guid from the note's fields, so re-importing an unchanged card is a duplicate in Anki, not a copy. */
export function guidFor(fields: string, modelId: number): string {
  const seed = `${modelId}\u0000${fields}`;
  const part = (n: number) => cyrb53(seed, n).toString(36).padStart(11, '0');
  return `${part(1)}${part(2)}`;
}

/** A stable positive deck id from the deck name (1 stays unused: it is Anki's Default). */
export function deckIdFor(deckName: string): number {
  const id = Math.floor(cyrb53(`deck:${deckName}`) % 2_147_483_647);
  return id <= 1 ? id + 2 : id;
}

/* ── Card text as Anki HTML ────────────────────────────────────────── */

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const fenceBody = (raw: string) => raw.replace(/^(`{3,}|~{3,})[^\n]*\n/, '').replace(/\s*(`{3,}|~{3,})\s*$/, '').replace(/\n$/, '');

/**
 * BlankLearn card text (inline Markdown) as an Anki HTML field: emphasis,
 * code and safe links become HTML, `$math$` becomes Anki's `\(...\)`, and
 * line breaks become `<br>`. Anything else is escaped plain text. Code and
 * maths are stashed first so formatting never reaches inside them, and
 * money amounts stay money: `keepMoney` marks them as escaped dollars,
 * which the maths patterns skip and the end of the pipeline unescapes.
 */
export function ankiHtml(text: string, mediaFiles?: ReadonlyMap<string, string>): string {
  const stashed: string[] = [];
  const stash = (raw: string) => `\u0000${stashed.push(raw) - 1}\u0000`;
  // Anki joins the fields of one note with U+001F, so the character can
  // never survive inside a field: a copied one becomes the space it usually means.
  let t = keepMoney(text.replace(/\u001f/g, ' ').split(CLOZE_GAP).join('____'));
  t = t.replace(/```[^\n]*\n[\s\S]*?```|~~~[^\n]*\n[\s\S]*?~~~|`[^`\n]+`/g, (raw) =>
    stash(`<code>${escapeHtml(raw.startsWith('`') && !raw.startsWith('```') && !raw.startsWith('~~~') ? raw.slice(1, -1) : fenceBody(raw)).replace(/\r\n|\r|\n/g, '<br>')}</code>`)
  );
  // Stored images become img fields naming their package file; any other
  // picture (a web address, or a stored image that is missing) keeps its
  // alt text, exactly as the app itself shows it without fetching anything.
  t = t.replace(/!\[([^\]]*)\]\((media:[^)\s]+|https?:[^)\s]+)\)/g, (_m, alt: string, dest: string) => {
    const ref = parseMediaReference(dest);
    // An occluded reference names its masked file only: falling back to the
    // plain picture would show the label printed on the diagram, which is
    // the answer the box exists to hide.
    const file = ref ? mediaFiles?.get(mediaFileKey(ref)) : undefined;
    return file ? stash(`<img src="${file}" alt="${escapeHtml(alt)}">`) : stash(escapeHtml(alt));
  });
  t = t.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_m, body: string) => stash(escapeHtml(`\\[${body}\\]`)));
  t = t.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_m, body: string) => stash(escapeHtml(`\\(${body}\\)`)));
  t = escapeHtml(t);
  t = t
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_\n]+)__/g, '<b>$1</b>')
    .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
    .replace(/(?<![\w*])\*([^*\s][^*]*?[^*\s]|[^\s*])\*(?![\w*])/g, '<i>$1</i>')
    .replace(/\[([^\]]+)\]\((https?:[^\s(]+(?:\([^)\s]*\)[^\s)]*)*)\)/g, '<a href="$2">$1</a>');
  t = t.replace(/\\\$/g, '$').replace(/\r\n|\r|\n/g, '<br>');
  return t.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stashed[Number(i)] ?? '');
}

/** The plain-text sort field Anki derives from the first field. */
function sortFieldOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ── The collection database (Anki schema 11) ──────────────────────── */

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld text not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

const DECK_CONF = {
  autoplay: true,
  dyn: false,
  id: 1,
  lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
  maxAge: 365,
  maxTaken: 60,
  mod: 0,
  name: 'Default',
  new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20 },
  replayq: true,
  rev: { bury: false, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, minSpace: 1, multiplicator: 1, perDay: 200 },
  timer: 0,
  usn: -1
};

function basicModel(nowMs: number) {
  const field = (name: string, ord: number) => ({ font: 'Arial', media: [] as string[], name, ord, rtl: false, size: 20, sticky: false });
  return {
    [BASIC_MODEL_ID]: {
      css: '.card {\n font-family: arial;\n font-size: 20px;\n text-align: center;\n color: black;\n background-color: white;\n}',
      did: null,
      flds: [field('Front', 0), field('Back', 1)],
      id: BASIC_MODEL_ID,
      latexPost: '\\end{document}',
      latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
      latexsvg: false,
      mod: nowMs,
      name: 'Basic',
      req: [[0, 'all', [0]]],
      sortf: 0,
      tmpls: [
        {
          afmt: '{{FrontSide}}\n\n<hr id="answer">\n\n{{Back}}',
          bafmt: '',
          bfont: '',
          bqfmt: '',
          bsize: 0,
          did: null,
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}'
        }
      ],
      type: 0,
      usn: -1
    }
  };
}

function deckEntry(deckId: number, deckName: string, nowMs: number) {
  return {
    [deckId]: {
      browserCollapsed: false,
      collapsed: false,
      conf: 1,
      desc: '',
      dyn: 0,
      extendNew: 10,
      extendRev: 50,
      filtered: false,
      id: deckId,
      lapse: DECK_CONF.lapse,
      lrnToday: [0, 0],
      mod: nowMs,
      name: deckName,
      new: DECK_CONF.new,
      newToday: [0, 0],
      reviewToday: [0, 0],
      rev: DECK_CONF.rev,
      revToday: [0, 0],
      timeToday: [0, 0],
      usn: -1
    }
  };
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

/** Load sql.js once. In the browser the wasm is a bundled asset URL; in Node it sits beside the script. */
function loadSql(): Promise<SqlJsStatic> {
  sqlPromise ??= initSqlJs(
    typeof window !== 'undefined' && typeof document !== 'undefined' ? { locateFile: () => wasmUrl } : undefined
  );
  return sqlPromise;
}

/**
 * Build an `.apkg` holding `cards` as Basic notes in one deck.
 * `nowMs` anchors every timestamp and id; pass a fixed value (as tests do)
 * for byte-identical output.
 */
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico'
};

/** The package file key a reference names: the bare id, or id plus its occlusion box. */
function mediaFileKey(ref: MediaReference): string {
  return ref.box ? `${ref.id}#${ref.box.x},${ref.box.y},${ref.box.w},${ref.box.h}` : ref.id;
}

/**
 * The picture with one rectangle painted over it, as PNG bytes, for Anki
 * fronts (Anki has no overlay layer). Browser-only: without a canvas there
 * is no masked file, and the caller leaves the front as alt text rather
 * than exporting the revealing original.
 */
async function maskedImageBytes(
  bytes: Uint8Array,
  mime: string,
  box: NonNullable<MediaReference['box']>
): Promise<{ mime: string; bytes: Uint8Array } | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    bitmap = await createImageBitmap(new Blob([copy], { type: mime }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    ctx.fillStyle = '#171717';
    ctx.fillRect(box.x * canvas.width, box.y * canvas.height, box.w * canvas.width, box.h * canvas.height);
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!out) return null;
    return { mime: 'image/png', bytes: new Uint8Array(await out.arrayBuffer()) };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** Bytes and mime type behind a `data:<mime>;base64,...` URL, or null when it is not one. */
function decodeDataUrl(dataUrl: string | null): { mime: string; bytes: Uint8Array } | null {
  const match = dataUrl ? /^data:([^;,]+);base64,([\s\S]*)$/.exec(dataUrl) : null;
  if (!match) return null;
  try {
    const binary = atob(match[2] as string);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { mime: match[1] as string, bytes };
  } catch {
    return null;
  }
}

export async function buildApkg(
  cards: readonly ApkgCard[],
  opts: { deckName: string; nowMs?: number; media?: (id: string) => string | null }
): Promise<Uint8Array> {
  const usable = cards.filter((c) => c.term.trim() && c.definition.trim());
  if (!usable.length) throw new Error('No cards to export.');
  // Stored card images travel with the package: each resolved image gets a
  // stable file name in first-use order, and its cards name that file.
  const resolveMedia = opts.media ?? ((id: string) => mediaDataUrl(id));
  const mediaById = new Map<string, string>();
  const mediaBytes = new Map<string, Uint8Array>();
  const settled = new Set<string>();
  for (const card of usable) {
    for (const text of [card.term, card.definition]) {
      for (const match of text.matchAll(/media:[a-z0-9]{6,24}(?:#[^)\s]+)?/g)) {
        const ref = parseMediaReference(match[0]);
        if (!ref) continue;
        const key = mediaFileKey(ref);
        if (settled.has(key)) continue;
        settled.add(key);
        const decoded = decodeDataUrl(resolveMedia(ref.id));
        if (!decoded) continue;
        // An occluded reference ships its masked variant only (see ankiHtml);
        // without a canvas to paint it, it ships nothing.
        const pictured = ref.box ? await maskedImageBytes(decoded.bytes, decoded.mime, ref.box) : decoded;
        if (!pictured) continue;
        const ext = EXT_BY_MIME[pictured.mime] ?? pictured.mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ?? 'bin';
        const filename = `${mediaBytes.size}.${ext || 'bin'}`;
        mediaById.set(key, filename);
        mediaBytes.set(filename, pictured.bytes);
      }
    }
  }
  // A note's guid derives from its fields alone, so a repeated pair would
  // export as a second note Anki then drops on import. Cards whose Markdown
  // differs but renders alike (`**x**` next to `__x__`) share one guid too;
  // either way only the first copy is worth a note.
  const seen = new Set<string>();
  const unique = usable
    .map((card) => ({ front: ankiHtml(card.term, mediaById), back: ankiHtml(card.definition, mediaById) }))
    .filter(({ front, back }) => {
      const flds = `${front}\u001f${back}`;
      if (seen.has(flds)) return false;
      seen.add(flds);
      return true;
    });
  const nowMs = opts.nowMs ?? Date.now();
  const deckName = opts.deckName.replace(/\s+/g, ' ').trim().slice(0, 120) || 'BlankLearn';
  const deckId = deckIdFor(deckName);
  const modSec = Math.floor(nowMs / 1000);

  const SQL = await loadSql();
  const db = new SQL.Database();
  try {
    db.run(SCHEMA);
    const models = JSON.stringify(basicModel(nowMs));
    // Every Anki-written collection carries the built-in Default deck next to
    // the custom ones; Anki decodes it as a full legacy deck, not a stub.
    const decks = JSON.stringify({
      ...deckEntry(1, 'Default', 0),
      ...deckEntry(deckId, deckName, nowMs)
    });
    const dconf = JSON.stringify({ 1: { ...DECK_CONF, mod: nowMs } });
    db.run('insert into col values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      1,
      modSec,
      nowMs,
      nowMs,
      11,
      0,
      0,
      0,
      '{}',
      models,
      decks,
      dconf,
      '{}'
    ]);
    unique.forEach(({ front, back }, i) => {
      const flds = `${front}\u001f${back}`;
      const sfld = sortFieldOf(front);
      const noteId = nowMs + i * 2;
      const cardId = nowMs + i * 2 + 1;
      db.run('insert into notes values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        noteId,
        guidFor(flds, BASIC_MODEL_ID),
        BASIC_MODEL_ID,
        modSec,
        0,
        ` ${APKG_TAG} `,
        flds,
        sfld,
        ankiCsum(sfld),
        0,
        ''
      ]);
      db.run('insert into cards values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        cardId,
        noteId,
        deckId,
        0,
        modSec,
        0,
        0,
        0,
        i + 1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ''
      ]);
    });
    const collection = db.export();
    // Only images a kept note actually names ride along; a duplicate card
    // dropped above must not strand its picture in the package.
    const referenced = new Set<string>();
    for (const { front, back } of unique) {
      for (const match of `${front}\n${back}`.matchAll(/<img src="([^"]+)"/g)) referenced.add(match[1] as string);
    }
    const keptMedia = [...mediaBytes].filter(([name]) => referenced.has(name));
    // Anki's layout: zip entries are named "0", "1", … and the media file
    // maps each number to the filename the card HTML references.
    const media = new TextEncoder().encode(
      JSON.stringify(Object.fromEntries(keptMedia.map(([name], at) => [String(at), name])))
    );
    return zipSync(
      {
        'collection.anki2': collection,
        media,
        ...Object.fromEntries(keptMedia.map(([name, bytes], at) => [String(at), bytes]))
      },
      { level: 6, mtime: new Date(nowMs) }
    );
  } finally {
    db.close();
  }
}

/** Build an `.apkg` of these cards now and download it. */
export async function downloadApkg(
  cards: readonly ApkgCard[],
  opts: { deckName: string }
): Promise<boolean> {
  const bytes = await buildApkg(cards, { deckName: opts.deckName, nowMs: Date.now() });
  return downloadBytesFile(`${fileStem(opts.deckName)}.apkg`, bytes, 'application/octet-stream');
}

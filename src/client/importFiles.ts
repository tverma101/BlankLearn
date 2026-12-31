/**
 * Import files from other apps, read entirely in the browser (issue #283):
 * Anki `.apkg` decks, and Obsidian/Notion Markdown-export zips. Quizlet's
 * own Export text is detected in `detectQuizletImport`.
 *
 * An `.apkg` is a zip holding a SQLite database (`collection.anki2`, or
 * `collection.anki21` in newer exports), a `media` JSON map and the media
 * files. The database is read with the small read-only SQLite table scanner
 * below — no SQL from the file is ever executed, and no dependency (or wasm
 * asset) is added. Zip entries are inflated with the browser's own
 * DecompressionStream, as `.docx` reading already does in `fileText.ts`.
 *
 * Size guards match `docs/SECURITY_MODEL.md`: the file itself may be at
 * most 10 MB and may unpack to at most 20 MB in total.
 */

import { cleanCardField, parseImport, type CardPair, type ImportOptions } from './cardIO';
import { splitLongText } from './splitText';

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_UNPACKED_BYTES = 20 * 1024 * 1024;
/**
 * Zip entries (files plus directories) in one import file. The 10 MB file and
 * 20 MB unpacked caps are the real bounds; this only stops an absurd central
 * directory. It was 1,000, which refused whole vault exports with more notes
 * than that — directories and non-Markdown files count too — even when every
 * note was small.
 */
export const MAX_IMPORT_ENTRIES = 10_000;
/** One Markdown file bigger than this is skipped (and listed), not imported. */
export const MAX_MARKDOWN_NOTE_BYTES = 1024 * 1024;

export class ImportFileError extends Error {}

export type SkippedItem = { name: string; reason: string };
/** One imported set: its cards, the deck it came from, and where that deck sat. */
export type ImportedCardGroup = { title: string; folderPath: string[]; cards: CardPair[] };
export type ImportedNoteFile = { title: string; body: string; folderPath: string[] };

type ZipLimits = {
  maxFileBytes?: number;
  maxUnpackedBytes?: number;
  maxEntries?: number;
  /**
   * Skip the declared unpacked-total gate in `listZipEntries`. The Markdown
   * path sets this: attachments it never reads must not reject the notes,
   * and the notes themselves are bounded by actually inflating each one
   * (per-note and total actual-size caps in `parseMarkdownZip`). Anki keeps
   * the full declared-total gate.
   */
  ignoreUnpackedTotal?: boolean;
};

// ── Zip ───────────────────────────────────────────────────────────────────────

export type ZipEntryInfo = {
  name: string;
  method: number;
  compressedSize: number;
  unpackedSize: number;
  localOffset: number;
};

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    }
  });
  const reader = input
    .pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        throw new ImportFileError('is too large once unpacked');
      }
      chunks.push(value);
    }
  } catch (err) {
    // A damaged deflate stream surfaces as a bare stream TypeError; keep the
    // ImportFileError contract every other unreadable zip already follows.
    if (err instanceof ImportFileError) throw err;
    throw new ImportFileError("isn't a readable zip file");
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Every entry in a zip's central directory, with the unpack guard applied up front. */
export function listZipEntries(bytes: Uint8Array, limits: ZipLimits = {}): ZipEntryInfo[] {
  const maxFile = limits.maxFileBytes ?? MAX_IMPORT_FILE_BYTES;
  const maxUnpacked = limits.maxUnpackedBytes ?? MAX_IMPORT_UNPACKED_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_IMPORT_ENTRIES;
  if (bytes.length > maxFile) throw new ImportFileError(`is too large (over ${Math.round(maxFile / 1024 / 1024)} MB)`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i -= 1) {
    // The end record's own comment length must land exactly at the end of the
    // file; a signature inside the comment (or other trailing bytes) is not it.
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ImportFileError("isn't a zip file");
  const count = view.getUint16(end + 10, true);
  if (count > maxEntries) throw new ImportFileError(`has too many files (over ${maxEntries})`);
  let p = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntryInfo[] = [];
  let unpackedTotal = 0;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new ImportFileError("isn't a readable zip file");
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const unpackedSize = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    if (compressedSize === 0xffffffff || unpackedSize === 0xffffffff) {
      throw new ImportFileError("is a zip64 file, which BlankLearn can't read");
    }
    if (!limits.ignoreUnpackedTotal) {
      unpackedTotal += unpackedSize;
      if (unpackedTotal > maxUnpacked) throw new ImportFileError('is too large once unpacked');
    }
    entries.push({
      name: decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)),
      method,
      compressedSize,
      unpackedSize,
      localOffset
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export async function readZipEntryBytes(bytes: Uint8Array, entry: ZipEntryInfo, limit: number): Promise<Uint8Array> {
  if (entry.unpackedSize > limit) throw new ImportFileError('is too large once unpacked');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localOffset;
  if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) {
    throw new ImportFileError("isn't a readable zip file");
  }
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  // The compressed bytes the central directory declares must actually be in the
  // file; a subarray would otherwise clamp the shortfall silently.
  if (start + entry.compressedSize > bytes.length) throw new ImportFileError("isn't a readable zip file");
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    // Stored bytes unpack one for one, so the compressed length is the unpacked
    // length — the same actual-size limit inflateRaw enforces applies here.
    if (entry.compressedSize > limit) throw new ImportFileError('is too large once unpacked');
    return new Uint8Array(data);
  }
  if (entry.method === 8) return inflateRaw(data, limit);
  throw new ImportFileError("is a zip BlankLearn can't read (unsupported compression)");
}

// ── SQLite (read-only table scan) ─────────────────────────────────────────────

export type SqliteValue = string | number | null | Uint8Array;
type SqliteRow = SqliteValue[];

const notSqlite = () => new ImportFileError("couldn't be read as an Anki deck (its database is damaged or in an unsupported format)");

function sqliteVarint(bytes: Uint8Array, at: number): { value: number; next: number } {
  let value = 0n;
  for (let i = 0; i < 9; i += 1) {
    if (at + i >= bytes.length) throw notSqlite();
    const byte = bytes[at + i] as number;
    if (i === 8) {
      value = (value << 8n) | BigInt(byte);
      return { value: Number(value), next: at + 9 };
    }
    value = (value << 7n) | BigInt(byte & 0x7f);
    if (!(byte & 0x80)) return { value: Number(value), next: at + i + 1 };
  }
  throw notSqlite();
}

function serialValue(bytes: Uint8Array, at: number, serial: number): SqliteValue {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (serial === 0) return null;
  if (serial === 1) return view.getInt8(at);
  if (serial === 2) return view.getInt16(at, false);
  if (serial === 3 || serial === 5) {
    const size = serial === 3 ? 3 : 6;
    let value = BigInt(view.getInt8(at));
    for (let i = 1; i < size; i += 1) value = (value << 8n) | BigInt(bytes[at + i] as number);
    return Number(value);
  }
  if (serial === 4) return view.getInt32(at, false);
  if (serial === 6) return Number(view.getBigInt64(at, false));
  if (serial === 7) return view.getFloat64(at, false);
  if (serial === 8) return 0;
  if (serial === 9) return 1;
  if (serial >= 12 && serial % 2 === 0) return bytes.slice(at, at + (serial - 12) / 2);
  if (serial >= 13) return new TextDecoder().decode(bytes.subarray(at, at + (serial - 13) / 2));
  throw notSqlite();
}

function parseRecord(payload: Uint8Array): SqliteRow {
  const header = sqliteVarint(payload, 0);
  const serials: number[] = [];
  let at = header.next;
  while (at < header.value) {
    const serial = sqliteVarint(payload, at);
    serials.push(serial.value);
    at = serial.next;
  }
  if (at !== header.value) throw notSqlite();
  let valueAt = header.value;
  return serials.map((serial) => {
    const size =
      serial === 0 || serial === 8 || serial === 9 ? 0 :
      serial === 1 ? 1 : serial === 2 ? 2 : serial === 3 ? 3 : serial === 4 ? 4 : serial === 5 ? 6 : serial === 6 || serial === 7 ? 8 :
      serial >= 12 ? (serial % 2 === 0 ? (serial - 12) / 2 : (serial - 13) / 2) : -1;
    if (size < 0 || valueAt + size > payload.length) throw notSqlite();
    const value = serialValue(payload, valueAt, serial);
    valueAt += size;
    return value;
  });
}

/** Column names from a CREATE TABLE statement, so schema additions at the end still map. */
function tableColumns(sql: string): string[] {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open < 0 || close <= open) return [];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of sql.slice(open + 1, close)) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts
    .map((part) => part.trim().replace(/^["[\]`]/, '').split(/[\s"[\]`]/)[0]?.toLowerCase() ?? '')
    .filter((name) => name && !['primary', 'foreign', 'unique', 'check', 'constraint'].includes(name));
}

type SqliteDb = { bytes: Uint8Array; pageSize: number; usable: number };

function pageAt(db: SqliteDb, page: number): Uint8Array {
  const start = (page - 1) * db.pageSize;
  if (page < 1 || start + db.pageSize > db.bytes.length) throw notSqlite();
  return db.bytes.subarray(start, start + db.pageSize);
}

/** Every row of one table b-tree (with its rowid), oldest overflow pages followed. */
function scanTable(db: SqliteDb, rootPage: number): Array<{ rowid: number; values: SqliteRow }> {
  const rows: Array<{ rowid: number; values: SqliteRow }> = [];
  const seenPages = new Set<number>();
  const visit = (pageNumber: number) => {
    if (seenPages.has(pageNumber)) throw notSqlite();
    seenPages.add(pageNumber);
    const page = pageAt(db, pageNumber);
    const headerAt = pageNumber === 1 ? 100 : 0;
    const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
    const kind = page[headerAt] as number;
    const cellCount = view.getUint16(headerAt + 3, false);
    const pointersAt = headerAt + (kind === 0x05 ? 12 : 8);
    if (kind === 0x05) {
      for (let i = 0; i < cellCount; i += 1) {
        const at = view.getUint16(pointersAt + i * 2, false);
        if (at + 4 > page.length) throw notSqlite();
        visit(view.getUint32(at, false));
      }
      visit(view.getUint32(headerAt + 8, false));
      return;
    }
    if (kind !== 0x0d) throw notSqlite();
    const maxLocal = db.usable - 35;
    const minLocal = Math.floor(((db.usable - 12) * 32) / 255) - 23;
    for (let i = 0; i < cellCount; i += 1) {
      const at = view.getUint16(pointersAt + i * 2, false);
      const length = sqliteVarint(page, at);
      const rowid = sqliteVarint(page, length.next);
      const spills = length.value > maxLocal;
      let local = length.value;
      if (spills) {
        local = minLocal + ((length.value - minLocal) % (db.usable - 4));
        if (local > maxLocal) local = minLocal;
      }
      // A spilling cell ends with the 4-byte first-overflow-page pointer.
      if (rowid.next + local + (spills ? 4 : 0) > page.length) throw notSqlite();
      // Every payload byte is a byte of the database file: `local` bytes sit on
      // this page, the rest on overflow pages that carry at most `usable - 4`
      // bytes each. A declared length past what the file's pages can hold is
      // corruption, never a size to allocate.
      const overflowCapacity = Math.floor(db.bytes.length / db.pageSize) * Math.max(0, db.usable - 4);
      if (length.value - local > overflowCapacity) throw notSqlite();
      const payload = new Uint8Array(length.value);
      payload.set(page.subarray(rowid.next, rowid.next + local));
      let filled = local;
      if (spills) {
        let overflowAt = view.getUint32(rowid.next + local, false);
        const seenOverflow = new Set<number>();
        while (filled < length.value) {
          if (overflowAt < 1 || seenOverflow.has(overflowAt)) throw notSqlite();
          seenOverflow.add(overflowAt);
          const overflow = pageAt(db, overflowAt);
          const next = new DataView(overflow.buffer, overflow.byteOffset, overflow.byteLength).getUint32(0, false);
          const take = Math.min(db.usable - 4, length.value - filled);
          payload.set(overflow.subarray(4, 4 + take), filled);
          filled += take;
          overflowAt = next;
        }
      }
      rows.push({ rowid: rowid.value, values: parseRecord(payload) });
    }
  };
  visit(rootPage);
  return rows;
}

/** Table name → its rows (as value arrays), plus each table's column names. */
export function readSqliteTables(bytes: Uint8Array): Map<string, { columns: string[]; rows: SqliteRow[] }> {
  const magic = 'SQLite format 3\u0000';
  if (bytes.length < 100 || new TextDecoder().decode(bytes.subarray(0, 16)) !== magic) throw notSqlite();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPageSize = header.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  if (!pageSize || pageSize & (pageSize - 1)) throw notSqlite();
  const db: SqliteDb = { bytes, pageSize, usable: pageSize - bytes[20]! };
  const tables = new Map<string, { columns: string[]; rows: SqliteRow[] }>();
  for (const { values } of scanTable(db, 1)) {
    const [type, name, , rootPage, sql] = values;
    if (type !== 'table' || typeof name !== 'string' || typeof rootPage !== 'number' || !rootPage) continue;
    const columns = typeof sql === 'string' ? tableColumns(sql) : [];
    // An INTEGER PRIMARY KEY column is the rowid: its record slot reads null
    // and the real id is the rowid the cell carried.
    const idAt = columns.indexOf('id');
    const rows = scanTable(db, rootPage).map(({ rowid, values: row }) => {
      if (idAt >= 0 && row[idAt] === null) row[idAt] = rowid;
      return row;
    });
    tables.set(name, { columns, rows });
  }
  return tables;
}

const columnIndex = (columns: string[], name: string, fallback: number) => {
  const at = columns.indexOf(name);
  return at >= 0 ? at : fallback;
};

// ── Anki ──────────────────────────────────────────────────────────────────────

// Named entities decks actually contain (web-copied decks encode accents and
// punctuation this way). Keys keep their case — &Eacute; is not &eacute; — so
// lookup tries the entity as written before any lowercased fallback.
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  dagger: '†', Dagger: '‡', hellip: '…', ndash: '–', mdash: '—', bull: '•',
  prime: '′', Prime: '″', trade: '™', euro: '€', permil: '‰', lsaquo: '‹', rsaquo: '›',
  iexcl: '¡', cent: '¢', pound: '£', curren: '¤', yen: '¥', brvbar: '¦', sect: '§',
  uml: '¨', ordf: 'ª', laquo: '«', shy: '­', copy: '©', reg: '®', macr: '¯', deg: '°',
  plusmn: '±', sup2: '²', sup3: '³', acute: '´', micro: 'µ', para: '¶', middot: '·',
  cedil: '¸', sup1: '¹', ordm: 'º', raquo: '»', frac14: '¼', frac12: '½', frac34: '¾', iquest: '¿'
};
{
  const lowerNames = [
    'agrave', 'aacute', 'acirc', 'atilde', 'auml', 'aring', 'aelig', 'ccedil',
    'egrave', 'eacute', 'ecirc', 'euml', 'igrave', 'iacute', 'icirc', 'iuml',
    'eth', 'ntilde', 'ograve', 'oacute', 'ocirc', 'otilde', 'ouml', 'times',
    'oslash', 'ugrave', 'uacute', 'ucirc', 'uuml', 'yacute', 'thorn', 'yuml'
  ];
  const upperNames = [
    'Agrave', 'Aacute', 'Acirc', 'Atilde', 'Auml', 'Aring', 'Aelig', 'Ccedil',
    'Egrave', 'Eacute', 'Ecirc', 'Euml', 'Igrave', 'Iacute', 'Icirc', 'Iuml',
    'Eth', 'Ntilde', 'Ograve', 'Oacute', 'Ocirc', 'Otilde', 'Ouml'
  ];
  lowerNames.forEach((name, i) => {
    NAMED_ENTITIES[name] = String.fromCodePoint(0xe0 + i);
  });
  upperNames.forEach((name, i) => {
    NAMED_ENTITIES[name] = String.fromCodePoint(0xc0 + i);
  });
  NAMED_ENTITIES.Oslash = String.fromCodePoint(0xd8);
  NAMED_ENTITIES.Ugrave = String.fromCodePoint(0xd9);
  NAMED_ENTITIES.Uacute = String.fromCodePoint(0xda);
  NAMED_ENTITIES.Ucirc = String.fromCodePoint(0xdb);
  NAMED_ENTITIES.Uuml = String.fromCodePoint(0xdc);
  NAMED_ENTITIES.Yacute = String.fromCodePoint(0xdd);
  NAMED_ENTITIES.Thorn = String.fromCodePoint(0xde);
}

// Greek letters, maths symbols, arrows and common symbols decks use for
// science text (&alpha;, &infin;, &rarr;…), by code point so the table
// stays readable. Keys keep their case, like the Latin-1 names above.
const EXTRA_ENTITY_CODEPOINTS: Record<string, number> = {
  Alpha: 0x391, Beta: 0x392, Gamma: 0x393, Delta: 0x394, Epsilon: 0x395, Zeta: 0x396, Eta: 0x397, Theta: 0x398,
  Iota: 0x399, Kappa: 0x39a, Lambda: 0x39b, Mu: 0x39c, Nu: 0x39d, Xi: 0x39e, Omicron: 0x39f, Pi: 0x3a0, Rho: 0x3a1,
  Sigma: 0x3a3, Tau: 0x3a4, Upsilon: 0x3a5, Phi: 0x3a6, Chi: 0x3a7, Psi: 0x3a8, Omega: 0x3a9,
  alpha: 0x3b1, beta: 0x3b2, gamma: 0x3b3, delta: 0x3b4, epsilon: 0x3b5, zeta: 0x3b6, eta: 0x3b7, theta: 0x3b8,
  iota: 0x3b9, kappa: 0x3ba, lambda: 0x3bb, mu: 0x3bc, nu: 0x3bd, xi: 0x3be, omicron: 0x3bf, pi: 0x3c0, rho: 0x3c1,
  sigmaf: 0x3c2, sigma: 0x3c3, tau: 0x3c4, upsilon: 0x3c5, phi: 0x3c6, chi: 0x3c7, psi: 0x3c8, omega: 0x3c9,
  thetasym: 0x3d1, upsih: 0x3d2, varphi: 0x3d5, piv: 0x3d6, varepsilon: 0x3f5, varrho: 0x3f1,
  forall: 0x2200, part: 0x2202, exist: 0x2203, empty: 0x2205, nabla: 0x2207, isin: 0x2208, notin: 0x2209, ni: 0x220b,
  prod: 0x220f, sum: 0x2211, minus: 0x2212, lowast: 0x2217, radic: 0x221a, prop: 0x221d, infin: 0x221e, ang: 0x2220,
  angle: 0x2220, and: 0x2227, or: 0x2228, cap: 0x2229, cup: 0x222a, int: 0x222b, there4: 0x2234, sim: 0x223c,
  cong: 0x2245, asymp: 0x2248, ne: 0x2260, equiv: 0x2261, le: 0x2264, ge: 0x2265, sub: 0x2282, sup: 0x2283,
  nsub: 0x2284, sube: 0x2286, supe: 0x2287, oplus: 0x2295, otimes: 0x2297, perp: 0x22a5, sdot: 0x22c5, mid: 0x2223,
  lceil: 0x2308, rceil: 0x2309, lfloor: 0x230a, rfloor: 0x230b, lang: 0x27e8, rang: 0x27e9, loz: 0x25ca,
  aleph: 0x2135, beth: 0x2136, gimel: 0x2137, daleth: 0x2138, wp: 0x2118, weierp: 0x2118, Re: 0x211c, Im: 0x2111,
  ohm: 0x2126, Ohm: 0x2126, mho: 0x2127, ell: 0x2113, hslash: 0x210f, fnof: 0x192, angst: 0xc5,
  larr: 0x2190, uarr: 0x2191, rarr: 0x2192, darr: 0x2193, harr: 0x2194, crarr: 0x21b5,
  lArr: 0x21d0, uArr: 0x21d1, rArr: 0x21d2, dArr: 0x21d3, hArr: 0x21d4,
  spades: 0x2660, clubs: 0x2663, hearts: 0x2665, diams: 0x2666, starf: 0x2605, star: 0x2606, check: 0x2713,
  ensp: 0x2002, emsp: 0x2003, thinsp: 0x2009, zwnj: 0x200c, zwj: 0x200d, lrm: 0x200e, rlm: 0x200f,
  not: 0xac, lowbar: 0x5f, bsol: 0x5c, sol: 0x2f, colon: 0x3a, comma: 0x2c, period: 0x2e, excl: 0x21, quest: 0x3f,
  commat: 0x40, lsqb: 0x5b, lbrack: 0x5b, rsqb: 0x5d, rbrack: 0x5d, lcub: 0x7b, lbrace: 0x7b, rcub: 0x7d, rbrace: 0x7d,
  Hat: 0x5e, oline: 0x203e, frasl: 0x2044
};
for (const [name, code] of Object.entries(EXTRA_ENTITY_CODEPOINTS)) {
  NAMED_ENTITIES[name] = String.fromCodePoint(code);
}

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    // Surrogate and out-of-range code points have no character: keep the
    // reference as written rather than storing a lone surrogate.
    const usable = (code: number) => code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      return usable(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      return usable(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });

/** A real tag: `<` plus a letter (or `/`, `!`, `?` opener). Plain `< b` or `<3` text is not a tag. */
const TAG_STRIP = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|<![^>]*>|<\?[^>]*>/g;

/** `<code>` inner HTML → text: line breaks stay breaks, other tags go, entities decode. */
const codeSpanText = (inner: string): string =>
  decodeEntities(
    inner
      .replace(/<br\b[^>]*>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
      .replace(/<(?:p|div)\b[^>]*>/gi, '\n')
      .replace(TAG_STRIP, '')
  )
    .replace(/\r\n?/g, '\n')
    .replace(/^(\s*\n)+/, '')
    .replace(/(\n\s*)+$/, '');

/** Anki field HTML → card text: breaks become spaces, images stay named, other tags go. */
export function ankiHtmlToText(html: string): string {
  // Code spans keep their exact characters: everything below (tag stripping,
  // MathJax conversion) must leave \(…\) inside <code> alone.
  const codeSpans: string[] = [];
  const stashed = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    codeSpans.push(inner);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  // Sound references have no text form here; the files themselves are
  // listed as skipped media by `parseAnkiPackage`.
  const withoutSounds = stashed.replace(/\[sound:[^\]]*\]/g, ' ');
  const withImages = withoutSounds.replace(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (_m, a, b, c) => {
    const src = decodeEntities(String(a ?? b ?? c ?? '')).split('/').pop() ?? '';
    return src ? ` [image: ${src}] ` : ' ';
  });
  const text = withImages
    .replace(/<br\b[^>]*>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, ' ')
    // Keep the emphasis a learner saw in Anki, as Markdown the card renderer
    // understands; the generic tag strip below would drop it silently.
    .replace(/<(?:b|strong)\b[^>]*>([\s\S]*?)<\/(?:b|strong)>/gi, (_m, inner: string) => `**${inner}**`)
    .replace(/<(?:i|em)\b[^>]*>([\s\S]*?)<\/(?:i|em)>/gi, (_m, inner: string) => `*${inner}*`)
    .replace(TAG_STRIP, '');
  // Anki MathJax uses \(…\) and \[…\]; cards render $…$ and $$…$$.
  const math = decodeEntities(text)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, body: string) => `$$${body}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, body: string) => `$${body}$`);
  const restored = math.replace(/\u0000(\d+)\u0000/g, (_m, at: string) => {
    const code = codeSpanText(codeSpans[Number(at)] ?? '');
    if (!code) return '';
    // Multi-line code keeps its breaks as a fenced block (which card-field
    // cleaning preserves); a code span holding a fence marker stays plain
    // text rather than breaking the fence. Single-line code stays plain.
    return code.includes('\n') && !code.includes('```') && !code.includes('~~~') ? `\n\`\`\`\n${code}\n\`\`\`\n` : code;
  });
  return cleanCardField(restored);
}

const clozePattern = () => /\{\{c(\d+)::([\s\S]*?)\}\}/g;

type AnkiNote = { mid: number; fields: string[] };
type AnkiCardRef = { nid: number; did: number; ord: number; id: number };

const textOf = (value: SqliteValue): string => {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return value === null ? '' : String(value);
};
const numOf = (value: SqliteValue): number => (typeof value === 'number' ? value : Number(textOf(value)) || 0);
const snippet = (fields: string[]) => {
  const first = ankiHtmlToText(fields[0] ?? '').replace(/\{\{c\d+::|\}\}/g, '').trim();
  return first ? first.slice(0, 40) : 'a note with no front text';
};

function deckParts(name: string): string[] {
  return name.split('::').map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * Read an Anki `.apkg`. Deck hierarchy (`Biology::Cell energy`) becomes the
 * group title (last part) plus `folderPath` (the parts above it). Basic
 * notes give one card per deck; cloze notes give one card per deletion,
 * with that deletion blanked and the others shown answered, as Anki does.
 * Media files are not imported; each is listed in `skipped`.
 */
export async function parseAnkiPackage(
  bytes: Uint8Array,
  fallbackTitle = 'Imported Anki deck',
  limits: ZipLimits = {}
): Promise<{ groups: ImportedCardGroup[]; skipped: SkippedItem[] }> {
  const entries = listZipEntries(bytes, limits);
  // Newer Anki writes the real collection zstd-compressed as .anki21b and a
  // small upgrade placeholder as .anki2. Importing the placeholder would
  // silently give the learner the wrong deck, so refuse with the way out.
  if (entries.some((e) => e.name === 'collection.anki21b')) {
    throw new ImportFileError(
      'is a newer Anki package (collection.anki21b, compressed). In Anki, export again with “Support older Anki versions” and import that file'
    );
  }
  const collection = entries.find((e) => e.name === 'collection.anki21') ?? entries.find((e) => e.name === 'collection.anki2');
  if (!collection) throw new ImportFileError("isn't an Anki .apkg file (no collection database inside)");
  const tables = readSqliteTables(await readZipEntryBytes(bytes, collection, limits.maxUnpackedBytes ?? MAX_IMPORT_UNPACKED_BYTES));
  const notesTable = tables.get('notes');
  const cardsTable = tables.get('cards');
  if (!notesTable || !cardsTable) throw new ImportFileError("isn't an Anki .apkg file (no notes or cards table)");

  // Deck names and note-type (model) cloze flags: schema 18 keeps a decks
  // table; schema 11 keeps both as JSON in the col table.
  const deckNames = new Map<number, string>();
  const clozeModels = new Set<number>();
  // Model id → template ord → the field that template's whole question side is
  // (when it is exactly one `{{Field}}` reference, as in Anki's own Basic and
  // reversed-card types). Used to give each of a note's cards its own front.
  const templateFronts = new Map<number, Map<number, number>>();
  const decksTable = tables.get('decks');
  if (decksTable) {
    const idAt = columnIndex(decksTable.columns, 'id', 0);
    const nameAt = columnIndex(decksTable.columns, 'name', 1);
    for (const row of decksTable.rows) deckNames.set(numOf(row[idAt]), textOf(row[nameAt]));
  }
  const colTable = tables.get('col');
  if (colTable?.rows.length) {
    const row = colTable.rows[0] as SqliteRow;
    if (!deckNames.size) {
      try {
        const decks = JSON.parse(textOf(row[columnIndex(colTable.columns, 'decks', 10)])) as Record<string, { id?: number; name?: string }>;
        for (const deck of Object.values(decks)) if (typeof deck?.name === 'string') deckNames.set(Number(deck.id), deck.name);
      } catch { /* decks fall back to the file name below */ }
    }
    try {
      const models = JSON.parse(textOf(row[columnIndex(colTable.columns, 'models', 9)])) as Record<
        string,
        { type?: number; flds?: Array<{ name?: string; ord?: number }>; tmpls?: Array<{ ord?: number; qfmt?: string }> }
      >;
      for (const [id, model] of Object.entries(models)) {
        if (model?.type === 1) clozeModels.add(Number(id));
        const fieldAt = new Map<string, number>();
        (model?.flds ?? []).forEach((field, index) => {
          if (typeof field?.name === 'string') fieldAt.set(field.name, typeof field.ord === 'number' ? field.ord : index);
        });
        const fronts = new Map<number, number>();
        for (const tmpl of model?.tmpls ?? []) {
          if (typeof tmpl?.ord !== 'number' || typeof tmpl.qfmt !== 'string') continue;
          const bare = /^\s*\{\{([^{}]+)\}\}\s*$/.exec(tmpl.qfmt)?.[1]?.trim();
          const at = bare ? fieldAt.get(bare) : undefined;
          if (at !== undefined) fronts.set(tmpl.ord, at);
        }
        if (fronts.size) templateFronts.set(Number(id), fronts);
      }
    } catch { /* cloze is still recognised from the notes themselves */ }
  }

  const notes = new Map<number, AnkiNote>();
  {
    const midAt = columnIndex(notesTable.columns, 'mid', 2);
    const fldsAt = columnIndex(notesTable.columns, 'flds', 5);
    for (const row of notesTable.rows) notes.set(numOf(row[0]), { mid: numOf(row[midAt]), fields: textOf(row[fldsAt]).split('\u001f') });
  }
  const cardRefs: AnkiCardRef[] = [];
  {
    const nidAt = columnIndex(cardsTable.columns, 'nid', 1);
    const didAt = columnIndex(cardsTable.columns, 'did', 2);
    const ordAt = columnIndex(cardsTable.columns, 'ord', 3);
    for (const row of cardsTable.rows) cardRefs.push({ id: numOf(row[0]), nid: numOf(row[nidAt]), did: numOf(row[didAt]), ord: numOf(row[ordAt]) });
  }
  cardRefs.sort((a, b) => a.id - b.id);

  const skipped: SkippedItem[] = [];
  const mediaNames = new Map<string, string>();
  const mediaEntry = entries.find((e) => e.name === 'media');
  if (mediaEntry) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(await readZipEntryBytes(bytes, mediaEntry, 1024 * 1024))) as Record<string, string>;
      for (const [index, filename] of Object.entries(parsed)) mediaNames.set(index, filename);
    } catch { /* file names fall back to the zip entry names */ }
  }
  for (const entry of entries) {
    if (entry.name === collection.name || entry.name === 'media') continue;
    skipped.push({ name: mediaNames.get(entry.name) ?? entry.name, reason: 'media files are not imported' });
  }
  // `[sound:…]` references name media the same way images do. List each
  // referenced file that the zip entries above did not already list, so a
  // sound the package carries is counted once, not twice.
  {
    const listed = new Set(skipped.map((item) => item.name));
    const soundNames = new Set<string>();
    for (const note of notes.values()) {
      for (const field of note.fields) {
        for (const match of field.matchAll(/\[sound:([^\]]+)\]/g)) {
          const name = (match[1] ?? '').trim().split('/').pop() ?? '';
          if (name) soundNames.add(name);
        }
      }
    }
    for (const name of soundNames) {
      if (!listed.has(name)) skipped.push({ name, reason: 'media files are not imported' });
    }
  }

  const cardsByNote = new Map<number, AnkiCardRef[]>();
  const missingNotes = new Set<number>();
  for (const card of cardRefs) {
    if (!notes.has(card.nid)) {
      if (!missingNotes.has(card.nid)) {
        missingNotes.add(card.nid);
        skipped.push({ name: `card ${card.id}`, reason: 'its note is missing from the deck file' });
      }
      continue;
    }
    cardsByNote.set(card.nid, [...(cardsByNote.get(card.nid) ?? []), card]);
  }
  for (const [nid, note] of notes) {
    if (!cardsByNote.has(nid)) skipped.push({ name: snippet(note.fields), reason: 'has no card in any deck' });
  }

  const groupsByDeck = new Map<number, ImportedCardGroup>();
  const groupFor = (did: number): ImportedCardGroup => {
    const existing = groupsByDeck.get(did);
    if (existing) return existing;
    const rawName = deckNames.get(did) ?? '';
    const parts = rawName && rawName !== 'Default' ? deckParts(rawName) : [];
    const group: ImportedCardGroup = {
      title: parts.length ? (parts[parts.length - 1] as string) : fallbackTitle,
      folderPath: parts.slice(0, -1),
      cards: []
    };
    groupsByDeck.set(did, group);
    return group;
  };

  for (const [nid, noteCards] of cardsByNote) {
    const note = notes.get(nid) as AnkiNote;
    const decks = [...new Set(noteCards.map((c) => c.did))];
    const clozeFieldAt = note.fields.findIndex((f) => /\{\{c\d+::/.test(f));
    const isCloze = clozeModels.has(note.mid) || clozeFieldAt >= 0;
    for (const did of decks) {
      const group = groupFor(did);
      if (!isCloze || clozeFieldAt < 0) {
        // One imported card per Anki card of the note in this deck: a reversed
        // card (ord 1, fronting the Back field) is a card of its own, not a
        // duplicate of ord 0. The front field comes from the card template
        // when that is a single `{{Field}}` reference; ord 0 without template
        // knowledge keeps the first field, as before. Any other card is listed
        // rather than silently dropped or guessed at.
        const rows = noteCards.filter((card) => card.did === did).sort((a, b) => a.ord - b.ord || a.id - b.id);
        for (const card of rows) {
          const frontAt = templateFronts.get(note.mid)?.get(card.ord) ?? (card.ord === 0 ? 0 : -1);
          if (frontAt < 0) {
            skipped.push({ name: snippet(note.fields), reason: `card ${card.ord + 1} uses a template BlankLearn can't read` });
            continue;
          }
          const term = ankiHtmlToText(note.fields[frontAt] ?? '');
          const definition = ankiHtmlToText(note.fields.filter((_, i) => i !== frontAt).join(' '));
          if (!term || !definition) {
            skipped.push({ name: snippet(note.fields), reason: 'has an empty front or back' });
            continue;
          }
          group.cards.push({ term, definition });
        }
        continue;
      }
      const clozeText = note.fields[clozeFieldAt] as string;
      const extra = ankiHtmlToText(note.fields.filter((_, i) => i !== clozeFieldAt).join(' '));
      const numbers = [...new Set([...clozeText.matchAll(clozePattern())].map((m) => Number(m[1])))].sort((a, b) => a - b);
      if (!numbers.length) {
        skipped.push({ name: snippet(note.fields), reason: 'is a cloze note with no deletions' });
        continue;
      }
      for (const number of numbers) {
        const answers: string[] = [];
        const blanked = clozeText.replace(clozePattern(), (_whole, at: string, body: string) => {
          const split = body.indexOf('::');
          const text = split >= 0 ? body.slice(0, split) : body;
          const hint = split >= 0 ? body.slice(split + 2) : '';
          if (Number(at) === number) {
            answers.push(ankiHtmlToText(text));
            return `______${hint ? ` (${hint})` : ''}`;
          }
          return text;
        });
        const term = ankiHtmlToText(blanked);
        const definition = cleanCardField([...answers, extra].filter(Boolean).join(' · '));
        if (!term || !definition || !answers.length || answers.some((answer) => !answer)) {
          skipped.push({ name: snippet(note.fields), reason: `cloze ${number} has an empty answer` });
          continue;
        }
        group.cards.push({ term, definition });
      }
    }
  }

  return { groups: [...groupsByDeck.values()].filter((g) => g.cards.length > 0), skipped };
}

// ── Markdown-export zips (Obsidian, Notion) ───────────────────────────────────

const MARKDOWN_FILE = /\.(md|markdown)$/i;
/** Slice by code point, so a cap landing inside an emoji never stores half of it. */
const sliceCodePoints = (s: string, length: number) => [...s].slice(0, length).join('');
const cleanPathPart = (part: string) => sliceCodePoints(part.replace(/\s+/g, ' ').trim(), 60);

/** A Markdown-export zip → one note per file (long files split into parts, like Add sources), folders kept as the note's path. */
export async function parseMarkdownZip(
  bytes: Uint8Array,
  limits: ZipLimits = {}
): Promise<{ notes: ImportedNoteFile[]; skipped: SkippedItem[] }> {
  // The declared total is ignored here (see ZipLimits): non-Markdown
  // attachments never inflate, and honest declared Markdown sizes past the
  // cap must not reject every note. The actual inflated total below bounds
  // the notes that are imported; the rest are listed as skipped.
  const entries = listZipEntries(bytes, { ...limits, ignoreUnpackedTotal: true });
  const notes: ImportedNoteFile[] = [];
  const skipped: SkippedItem[] = [];
  const totalCap = limits.maxUnpackedBytes ?? MAX_IMPORT_UNPACKED_BYTES;
  const totalLabel = totalCap >= 1024 * 1024 ? `${Math.round(totalCap / (1024 * 1024))} MB` : `${totalCap} bytes`;
  const overTotalReason = `was not imported because the unpacked notes exceed ${totalLabel} in total`;
  let actualTotal = 0;
  let overTotal = false;
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/');
    const parts = name.split('/').filter((part) => part !== '' && part !== '.');
    if (!parts.length || name.endsWith('/')) continue;
    // macOS zips carry AppleDouble metadata (`__MACOSX/…`, `._file` twins) for
    // every real file. It is archiver noise like a directory entry, never a
    // note the learner wrote, so it is passed over rather than listed.
    if (parts.includes('__MACOSX') || (parts[parts.length - 1] as string).startsWith('._')) continue;
    if (parts.includes('..')) {
      skipped.push({ name: entry.name, reason: 'has an unsafe path in the zip' });
      continue;
    }
    const fileName = parts[parts.length - 1] as string;
    if (!MARKDOWN_FILE.test(fileName)) {
      skipped.push({ name: entry.name, reason: 'is not a Markdown file' });
      continue;
    }
    if (entry.unpackedSize > MAX_MARKDOWN_NOTE_BYTES) {
      skipped.push({ name: entry.name, reason: 'is too large to import as a note' });
      continue;
    }
    if (overTotal) {
      skipped.push({ name: entry.name, reason: overTotalReason });
      continue;
    }
    // One damaged entry (bad deflate stream, lying sizes) is listed and the
    // rest of the zip still imports, like every other skip.
    let body: string;
    try {
      const raw = await readZipEntryBytes(bytes, entry, MAX_MARKDOWN_NOTE_BYTES);
      actualTotal += raw.byteLength;
      if (actualTotal > totalCap) {
        overTotal = true;
        skipped.push({ name: entry.name, reason: overTotalReason });
        continue;
      }
      body = new TextDecoder()
        .decode(raw)
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    } catch (err) {
      skipped.push({
        name: entry.name,
        reason: err instanceof ImportFileError ? err.message : "couldn't be read (its zip entry is damaged)"
      });
      continue;
    }
    if (!body.trim()) {
      skipped.push({ name: entry.name, reason: 'is empty' });
      continue;
    }
    // A closing # sequence needs whitespace before it; "# C#" is the title C#.
    const heading = /^\s*#\s+(.+?)(?:\s+#+)?\s*(?:\n|$)/.exec(body)?.[1];
    const stem = fileName
      .replace(MARKDOWN_FILE, '')
      // Notion appends a 32-hex page id to file names ("Geography abc123…").
      .replace(/\s+[0-9a-f]{32}$/i, '');
    const title = sliceCodePoints(heading ? heading.replace(/\s+/g, ' ').trim() : cleanPathPart(stem), 120) || 'Untitled note';
    const folderPath = parts.slice(0, -1).map(cleanPathPart).filter(Boolean);
    // A note longer than one study set can hold becomes numbered parts, as a
    // .md file added through Add sources does, instead of one unstudyable note.
    const bodies = splitLongText(body);
    bodies.forEach((part, index) => {
      let partTitle = title;
      if (bodies.length > 1) {
        const suffix = ` (part ${index + 1} of ${bodies.length})`;
        partTitle = `${sliceCodePoints(title, Math.max(1, 120 - suffix.length)).trimEnd()}${suffix}`;
      }
      notes.push({ title: partTitle, body: part, folderPath });
    });
  }
  return { notes, skipped };
}

/** Route a zip by what is inside it: an Anki collection, or Markdown notes. */
export async function parseImportZip(
  bytes: Uint8Array,
  fallbackTitle = 'Imported deck',
  limits: ZipLimits = {}
): Promise<
  | { kind: 'anki'; groups: ImportedCardGroup[]; skipped: SkippedItem[] }
  | { kind: 'notes'; notes: ImportedNoteFile[]; skipped: SkippedItem[] }
> {
  // Routing must not reject an attachment-heavy Markdown vault on the
  // declared total: the Markdown path bounds notes by actual inflated
  // bytes, while the Anki path re-lists with the full declared-total cap.
  const entries = listZipEntries(bytes, { ...limits, ignoreUnpackedTotal: true });
  if (entries.some((e) => e.name === 'collection.anki2' || e.name === 'collection.anki21' || e.name === 'collection.anki21b')) {
    const { groups, skipped } = await parseAnkiPackage(bytes, fallbackTitle, limits);
    return { kind: 'anki', groups, skipped };
  }
  if (entries.some((e) => MARKDOWN_FILE.test(e.name.replace(/\\/g, '/')))) {
    const { notes, skipped } = await parseMarkdownZip(bytes, limits);
    return { kind: 'notes', notes, skipped };
  }
  throw new ImportFileError("isn't an Anki .apkg file or a Markdown-export zip");
}

// ── Quizlet Export text ───────────────────────────────────────────────────────

const QUIZLET_TERM_SEPARATORS = ['\t', ',', ' - ', ' — ', ' – ', ': ', ' | '] as const;
const QUIZLET_CARD_SEPARATORS = ['\n', '; ', ';', '\n\n'] as const;

/**
 * Detect the separators in Quizlet's own Export text (the app offers Tab or
 * Comma between term and definition, and New line, Semicolon or a custom
 * string between cards). Each candidate is scored by how many chunks hold
 * both sides; Quizlet's default (tab, newline) wins ties. The returned
 * options feed straight into `parseImport`.
 */
export function detectQuizletImport(text: string): { options: ImportOptions; cards: CardPair[]; skipped: number } {
  const source = text.replace(/\r\n?/g, '\n');
  const hasBlankLine = source.includes('\n\n');
  const hasLines = source.trim().includes('\n');
  const hasTabs = source.includes('\t');
  let best: { options: ImportOptions; score: number } | null = null;
  for (const termSep of QUIZLET_TERM_SEPARATORS) {
    for (const cardSep of QUIZLET_CARD_SEPARATORS) {
      // A bare ";" separates cards only in a one-line list; on several lines,
      // or beside tabs, it belongs to a definition ("move fast;operate").
      if (cardSep === ';' && (hasLines || (termSep !== '\t' && hasTabs))) continue;
      let score = 0;
      for (const chunk of source.split(cardSep)) {
        // Blank lines only count against a plain-newline split: they are the
        // card break in that layout, not empty cards.
        if (!chunk.trim()) {
          if (hasBlankLine && cardSep === '\n') score -= 1;
          continue;
        }
        const at = chunk.indexOf(termSep);
        const term = at < 0 ? '' : chunk.slice(0, at).trim();
        const definition = at < 0 ? '' : chunk.slice(at + termSep.length).trim();
        score += term && definition ? 2 : -1;
      }
      if (!best || score > best.score) {
        best = {
          score,
          options: {
            term: termSep === '\t' ? 'tab' : termSep === ',' ? 'comma' : 'custom',
            card: cardSep === '\n' ? 'newline' : cardSep === '; ' || cardSep === ';' ? 'semicolon' : 'custom',
            customTerm: termSep === '\t' || termSep === ',' ? undefined : termSep,
            customCard: cardSep === '\n\n' ? '\n\n' : undefined
          }
        };
      }
    }
  }
  const options = best?.score && best.score > 0 ? best.options : { term: 'tab', card: 'newline' } as ImportOptions;
  const { cards, skipped } = parseImport(text, options);
  return { options, cards, skipped };
}

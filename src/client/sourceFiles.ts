/**
 * "Add sources": any mix of files, folders and zips, read in the browser and
 * turned into notes (documents, photos and scans) or card sets (card lists
 * and Anki decks).
 * Nothing here saves anything; the dialog does, once the learner says so.
 *
 * A document longer than one study set can hold is split into parts at its
 * headings instead of being refused, so a whole textbook chapter goes in.
 */

import { MAX_CARDS } from '../core/facts';
import { notesFromCards, parseImport, usableImportCards, type CardPair } from './cardIO';
import type { ImportedCardGroup, ImportedNoteFile } from './importFiles';
import { preparePicture } from './media';
import { MAX_NOTE_TITLE, NOTE_HEADING } from './notes';
import { byteLength, decodeTextFile, documentKind, MAX_DOCUMENT_BYTES, MAX_SOURCE_BYTES, readDocumentText } from './readNotes';

/** A file to read and the folders it sat in, outermost first. */
export type SourceFile = { file: File; path: string[] };

/** A note to add. A photo or a scan has no text, only its pictures, stored when the note is. */
export type SourceNote = ImportedNoteFile & { pictures?: Blob[] };

export type SourceResult = { notes: SourceNote[]; groups: ImportedCardGroup[]; /** Files inside a zip that could not be used. */ skipped: number } | { error: string };

/**
 * What the file pickers offer; folders and drops are filtered by `isSourceName`.
 * `image/*` is what makes a phone offer its photos and camera, with iPhone photos handed over as JPEG.
 */
export const SOURCE_ACCEPT = 'image/*,.pdf,.docx,.pptx,.md,.markdown,.txt,.csv,.tsv,.apkg,.zip';
const SOURCE_NAME = /\.(pdf|docx|pptx|md|markdown|txt|csv|tsv|apkg|zip|png|jpe?g|webp|gif|avif|bmp|hei[cf])$/i;
const PICTURE_EXT = /^(?:png|jpe?g|webp|gif|avif|bmp|hei[cf])$/;
export const isSourceName = (name: string): boolean => SOURCE_NAME.test(name);

/** Files read in one go; more than a whole semester of material. */
export const MAX_SOURCE_FILES = 500;
/** Room for the title line within the 100 KB a study set can hold. */
export const MAX_PART_BYTES = 96 * 1024;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_CARD_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ZIP_UNPACKED_BYTES = 200 * 1024 * 1024;
const PDF_LIMITS = { maxPages: 1500, maxChars: 5_000_000 };

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`);
const cleanPart = (part: string) => [...part.replace(/\s+/g, ' ').trim()].slice(0, 60).join('');
/** A title as plain text: Markdown and math marks in file names and pasted titles become spaces. A # is a mark only on its own, so "C#" keeps it. */
const cleanSourceTitle = (raw: string): string =>
  [...raw.replace(/\\#/g, '#').replace(/[\\`*_$<>\[\]{}|]/g, ' ').replace(/(^|\s)#+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, Math.min(110, MAX_NOTE_TITLE)).join('');
const withPart = (title: string, suffix: string): string =>
  `${[...title].slice(0, Math.max(1, MAX_NOTE_TITLE - suffix.length)).join('').trimEnd()}${suffix}`;

/** A file name as a title: no extension, no Notion page id, underscores as spaces. */
export const titleFromFileName = (name: string): string =>
  cleanSourceTitle(name.replace(/\.[^.]+$/, '').replace(/\s+[0-9a-f]{32}$/i, '').replace(/_+/g, ' ')) || 'Untitled note';

/** The text's blocks (paragraphs, lists, whole code fences and math blocks), so a split never lands inside one. */
function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const mark = /^(`{3,}|~{3,}|\$\$)/.exec(trimmed)?.[1];
    if (fence !== null) {
      current.push(line);
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      else if (fence === '$$' && trimmed.endsWith('$$')) fence = null;
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) flush();
    // A fence or math block starts its own block, so a cut can wrap it whole.
    if (mark && current.length) flush();
    current.push(line);
    if (mark && !(mark === '$$' && trimmed.length > 2 && trimmed.endsWith('$$'))) fence = mark;
  }
  flush();
  return blocks;
}

/** One block too big for a part on its own, cut at line ends, then at spaces. */
function cutBlock(block: string, max: number): string[] {
  const out: string[] = [];
  let current = '';
  const push = (piece: string, joiner: string) => {
    const next = current ? `${current}${joiner}${piece}` : piece;
    if (byteLength(next) <= max) {
      current = next;
      return;
    }
    if (current) out.push(current);
    current = piece;
  };
  for (const line of block.split('\n')) {
    if (byteLength(line) <= max) push(line, '\n');
    else {
      // Built word by word in chunks: measuring the whole run per word would be quadratic.
      let run = '';
      let bytes = 0;
      for (const word of line.match(/\S+\s*|\s+/g) ?? []) {
        const n = byteLength(word);
        if (run && bytes + n > max) {
          push(run.trimEnd(), '\n');
          run = '';
          bytes = 0;
        }
        if (n > max) {
          const chars = [...word];
          const step = Math.max(1, Math.floor(max / 4));
          for (let i = 0; i < chars.length; i += step) push(chars.slice(i, i + step).join(''), '\n');
          continue;
        }
        run += word;
        bytes += n;
      }
      if (run.trim()) push(run.trimEnd(), '\n');
    }
  }
  if (current) out.push(current);
  return out;
}

/** One oversized block, wrapped again in its fence or math delimiters when it is cut. */
function cutOversizedBlock(block: string, max: number): string[] {
  const lines = block.split('\n');
  let closingAt = lines.length - 1;
  while (closingAt > 0 && !lines[closingAt]!.trim()) closingAt -= 1;
  const first = lines[0]!.trim();
  const openFence = /^(`{3,}|~{3,})/.exec(first)?.[1];
  if (openFence && closingAt > 0) {
    const closeLine = lines[closingAt]!.trim();
    if (closeLine[0] === openFence[0] && closeLine.length >= openFence.length) {
      const open = lines[0]!;
      const close = lines[closingAt]!;
      const overhead = byteLength(open) + byteLength(close) + 2;
      if (max > overhead + 1) {
        const inner = lines.slice(1, closingAt).join('\n');
        return cutBlock(inner, max - overhead).map((piece) => `${open}\n${piece}\n${close}`);
      }
    }
  }
  const start = block.indexOf('$$');
  const end = block.lastIndexOf('$$');
  if (block.trimStart().startsWith('$$') && block.trimEnd().endsWith('$$') && end > start + 1) {
    const overhead = 6; // $$\n + \n$$
    if (max > overhead + 1) {
      const inner = block.slice(start + 2, end).trim();
      if (inner) return cutBlock(inner, max - overhead).map((piece) => `$$\n${piece}\n$$`);
    }
  }
  return cutBlock(block, max);
}

/** Text in parts of at most `max` bytes, cut at a heading when one is near the end of a part. */
export function splitLongText(text: string, max = MAX_PART_BYTES): string[] {
  if (byteLength(text) <= max) return [text];
  const blocks = blocksOf(text).flatMap((block) => (byteLength(block) > max ? cutOversizedBlock(block, max) : [block]));
  const sizes = blocks.map((block) => byteLength(block) + 2);
  const parts: string[] = [];
  let from = 0;
  while (from < blocks.length) {
    let to = from;
    let total = 0;
    while (to < blocks.length && total + (sizes[to] as number) <= max + 2) {
      total += sizes[to] as number;
      to += 1;
    }
    if (to === from) to = from + 1;
    if (to < blocks.length) {
      // Prefer ending before the last heading in the back half of the part.
      let kept = total;
      for (let i = to; i > from + 1; i -= 1) {
        if (i < to) kept -= sizes[i] as number;
        if (kept < max / 2) break;
        if (/^\s*#{1,3}\s/.test(blocks[i] as string)) {
          to = i;
          break;
        }
      }
    }
    parts.push(blocks.slice(from, to).join('\n\n'));
    from = to;
  }
  return parts;
}

/** A document's text as one note, or several numbered parts when one set could not hold it. */
export function notesFromText(name: string, raw: string, path: readonly string[]): ImportedNoteFile[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const heading = NOTE_HEADING.exec(text);
  const title = (heading ? cleanSourceTitle(heading[1] as string) : '') || titleFromFileName(name);
  const body = heading ? text.slice(heading[0].length).trim() : text;
  const folderPath = path.map(cleanPart).filter(Boolean);
  const parts = splitLongText(body);
  return parts.map((part, i) => ({ title: parts.length > 1 ? withPart(title, ` (part ${i + 1} of ${parts.length})`) : title, body: part, folderPath }));
}

/** Cards as sets that fit MAX_CARDS and the notes size limit. */
function groupsOf(title: string, cards: readonly CardPair[], folderPath: string[]): ImportedCardGroup[] {
  const usable = usableImportCards(cards).cards;
  if (!usable.length) return [];
  const cleanTitle = cleanSourceTitle(title) || 'Imported cards';
  // Leave room for the header and the " (1 of 2)" suffix the final titles carry.
  const headerBytes = byteLength(notesFromCards(cleanTitle, []));
  const bodyBytes = (pairs: readonly CardPair[]) => byteLength(notesFromCards(cleanTitle, pairs)) - headerBytes;
  const budget = MAX_SOURCE_BYTES - headerBytes - 40;
  const chunks: CardPair[][] = [];
  let current: CardPair[] = [];
  let used = 0;
  for (const pair of usable) {
    const bytes = bodyBytes([pair]);
    if (current.length && (current.length >= MAX_CARDS || used + bytes > budget)) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(pair);
    used += bytes;
  }
  if (current.length) chunks.push(current);
  const count = chunks.length;
  return chunks.map((group, i) => ({
    title: count > 1 ? withPart(cleanTitle, ` (${i + 1} of ${count})`) : cleanTitle,
    folderPath,
    cards: group
  }));
}

const onlyNotes = (notes: SourceNote[]): SourceResult => ({ notes, groups: [], skipped: 0 });
const pictureNote = (name: string, folderPath: string[], pictures: Blob[]): SourceResult => onlyNotes([{ title: titleFromFileName(name), body: '', folderPath, pictures }]);

const abortError = () => new DOMException('Aborted', 'AbortError');
const isAbort = (err: unknown, signal?: AbortSignal) => Boolean(signal?.aborted) || (err instanceof DOMException && err.name === 'AbortError');
const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw abortError();
};

/** A PDF of pictures: kept as one note with a picture per page, since there is no text to pull out. */
async function readScan(file: File, folderPath: string[], say?: (progress: string) => void, signal?: AbortSignal): Promise<SourceResult> {
  try {
    throwIfAborted(signal);
    const { scannedPdfPictures } = await import('./ai/pdfImages');
    throwIfAborted(signal);
    const pictures = await scannedPdfPictures(new Uint8Array(await file.arrayBuffer()), {
      name: file.name,
      maxBytes: MAX_DOCUMENT_BYTES,
      onProgress: (done, total) => say?.(`Reading page ${done} of ${total}…`),
      ...(signal ? { signal } : {})
    });
    throwIfAborted(signal);
    return pictureNote(file.name, folderPath, pictures);
  } catch (error) {
    if (isAbort(error, signal)) throw error instanceof DOMException && error.name === 'AbortError' ? error : abortError();
    return { error: error instanceof Error ? error.message : `Couldn't read ${file.name}.` };
  }
}

async function readZip(source: SourceFile, signal?: AbortSignal): Promise<SourceResult> {
  const { file } = source;
  const { ImportFileError, listZipEntries, parseAnkiPackage, readZipEntryBytes } = await import('./importFiles');
  try {
    throwIfAborted(signal);
    const bytes = new Uint8Array(await file.arrayBuffer());
    throwIfAborted(signal);
    const limits = { maxFileBytes: MAX_DOCUMENT_BYTES, maxUnpackedBytes: MAX_ZIP_UNPACKED_BYTES };
    const entries = listZipEntries(bytes, { ...limits, ignoreUnpackedTotal: true });
    if (entries.some((e) => /^collection\.anki2(?:1b?)?$/.test(e.name))) {
      const deck = await parseAnkiPackage(bytes, titleFromFileName(file.name), limits);
      throwIfAborted(signal);
      const groups = deck.groups.flatMap((g) => groupsOf(g.title, g.cards, [...source.path, ...g.folderPath]));
      return groups.length ? { notes: [], groups, skipped: deck.skipped.length } : { error: `${file.name} has no cards BlankLearn can use.` };
    }
    const out: { notes: SourceNote[]; groups: ImportedCardGroup[]; skipped: number } = { notes: [], groups: [], skipped: 0 };
    let unpacked = 0;
    let files = 0;
    for (const entry of entries) {
      throwIfAborted(signal);
      const parts = entry.name.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.');
      const name = parts.at(-1);
      // Directories, archiver leftovers and hidden files are noise, not skipped work.
      if (!name || /[\\/]$/.test(entry.name) || parts.includes('__MACOSX') || parts.some((part) => part.startsWith('.'))) continue;
      files += 1;
      if (files > MAX_SOURCE_FILES || !isSourceName(name) || /\.(zip|apkg)$/i.test(name) || entry.unpackedSize > MAX_DOCUMENT_BYTES || unpacked + entry.unpackedSize > MAX_ZIP_UNPACKED_BYTES) {
        out.skipped += 1;
        continue;
      }
      try {
        // The declared size can lie: never unpack past what is left of the total budget.
        const remaining = Math.min(MAX_DOCUMENT_BYTES, MAX_ZIP_UNPACKED_BYTES - unpacked);
        const data = await readZipEntryBytes(bytes, entry, Math.max(0, remaining));
        throwIfAborted(signal);
        unpacked += data.byteLength;
        const read = await readSource({ file: new File([data as BlobPart], name), path: [...source.path, ...parts.slice(0, -1)] }, undefined, signal);
        if ('error' in read) out.skipped += 1;
        else {
          out.notes.push(...read.notes);
          out.groups.push(...read.groups);
        }
      } catch (err) {
        if (isAbort(err, signal)) throw err instanceof DOMException && err.name === 'AbortError' ? err : abortError();
        out.skipped += 1;
      }
    }
    return out.notes.length || out.groups.length ? out : { error: `${file.name} has no notes, photos or cards BlankLearn can read.` };
  } catch (err) {
    if (isAbort(err, signal)) throw err instanceof DOMException && err.name === 'AbortError' ? err : abortError();
    return { error: err instanceof ImportFileError ? `${file.name} ${err.message}.` : `Couldn't read ${file.name}.` };
  }
}

/** Read one file into notes or card sets, or say why it can't be used. `say` hears how a long one is going. Never throws, except AbortError when stopped. */
export async function readSource(source: SourceFile, say?: (progress: string) => void, signal?: AbortSignal): Promise<SourceResult> {
  const { file, path } = source;
  const ext = SOURCE_NAME.exec(file.name)?.[1]?.toLowerCase();
  const folderPath = path.map(cleanPart).filter(Boolean);
  try {
    throwIfAborted(signal);
    if (!ext) {
      if (/\.svg$/i.test(file.name)) return { error: `${file.name} is a drawing file. Save it as PNG or JPEG first.` };
      if (/\.json$/i.test(file.name)) return { error: `${file.name} looks like a backup. Use Import cards under Sets and quizzes, or Settings for a full backup.` };
      if (/\.(doc|ppt|pages|key|rtf|odt)$/i.test(file.name)) return { error: `${file.name} is in a format BlankLearn can't read. Save it as .docx, .pptx or .pdf first.` };
      return { error: `${file.name} isn't a file BlankLearn can read.` };
    }
    if (ext === 'zip' || ext === 'apkg') {
      if (file.size > MAX_DOCUMENT_BYTES) return { error: `${file.name} is ${size(file.size)}; the limit is ${size(MAX_DOCUMENT_BYTES)}. Drop the folder itself instead.` };
      return await readZip(source, signal);
    }
    if (PICTURE_EXT.test(ext)) {
      const type = file.type.startsWith('image/') ? file.type : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
      try {
        const picture = await preparePicture(file.slice(0, file.size, type), file.name);
        throwIfAborted(signal);
        return pictureNote(file.name, folderPath, [picture]);
      } catch (error) {
        if (isAbort(error, signal)) throw error instanceof DOMException && error.name === 'AbortError' ? error : abortError();
        return { error: error instanceof Error ? error.message : `Couldn't open ${file.name}.` };
      }
    }
    const kind = documentKind(file.name);
    if (kind) {
      const read = await readDocumentText(file, kind, PDF_LIMITS, signal);
      throwIfAborted(signal);
      if ('error' in read) return read.scanned ? await readScan(file, folderPath, say, signal) : read;
      const notes = notesFromText(file.name, read.text, folderPath);
      return notes.length ? onlyNotes(notes) : { error: `${file.name} has no text.` };
    }
    const cards = ext === 'csv' || ext === 'tsv';
    const limit = cards ? MAX_CARD_FILE_BYTES : MAX_TEXT_BYTES;
    if (file.size > limit) return { error: `${file.name} is ${size(file.size)}; the limit is ${size(limit)}.` };
    const text = decodeTextFile(new Uint8Array(await file.arrayBuffer()));
    throwIfAborted(signal);
    if (text.includes('\u0000')) return { error: `${file.name} doesn't look like a text file.` };
    if (cards) {
      const groups = groupsOf(titleFromFileName(file.name), parseImport(text.replace(/^\uFEFF/, ''), { term: ext === 'csv' ? 'comma' : 'tab', card: 'newline' }).cards, folderPath);
      return groups.length ? { notes: [], groups, skipped: 0 } : { error: `${file.name} has no rows with a term and a definition.` };
    }
    const notes = notesFromText(file.name, text, folderPath);
    return notes.length ? onlyNotes(notes) : { error: `${file.name} is empty.` };
  } catch (err) {
    if (isAbort(err, signal)) throw err instanceof DOMException && err.name === 'AbortError' ? err : abortError();
    return { error: `Couldn't read ${file.name}.` };
  }
}

/** Files a folder carries that nobody means to add. */
const isNoise = (name: string) => name.startsWith('.') || name === 'node_modules' || name === '__MACOSX' || name === 'Thumbs.db' || name === 'desktop.ini';

/** Files from a picker; a folder picker names each file's folders in `webkitRelativePath`. */
export function pickedFiles(files: Iterable<File>): SourceFile[] {
  const out: SourceFile[] = [];
  for (const file of files) {
    const path = (file.webkitRelativePath ?? '').split('/').slice(0, -1);
    if (isNoise(file.name) || path.some(isNoise)) continue;
    // A folder brings everything in it: keep what can be read, not its code and videos.
    if (path.length && !isSourceName(file.name)) continue;
    out.push({ file, path });
  }
  return out;
}

const readEntries = (dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> =>
  new Promise((resolve) => {
    const reader = dir.createReader();
    const all: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries(
        (batch) => {
          if (!batch.length || all.length > MAX_SOURCE_FILES * 4) return resolve(all);
          all.push(...batch);
          next();
        },
        () => resolve(all)
      );
    next();
  });

/** Files from a drop, folders walked. `entries` must be taken inside the drop event itself. */
export async function droppedFiles(drop: FileDrop): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  const walk = async (entry: FileSystemEntry, path: string[]): Promise<void> => {
    if (out.length >= MAX_SOURCE_FILES || isNoise(entry.name)) return;
    if (entry.isDirectory) {
      for (const child of await readEntries(entry as FileSystemDirectoryEntry)) await walk(child, [...path, entry.name]);
    } else if (!path.length || isSourceName(entry.name)) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) out.push({ file, path });
    }
  };
  if (drop.entries.some((entry) => entry.isDirectory)) {
    for (const entry of drop.entries) await walk(entry, []);
    return out;
  }
  return pickedFiles(drop.files);
}

/** What a drop held, taken synchronously (the browser empties it after the event). */
export type FileDrop = { files: File[]; entries: FileSystemEntry[] };

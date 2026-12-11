/** Local notes-file extraction: the same rules for new sets and AI references. */

import { FileTextError, MAX_DOCUMENT_BYTES, readDocxText, readPdfText } from './fileText';

export const MAX_SOURCE_BYTES = 100 * 1024;

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Read a dropped or picked notes file as text, or explain why it can't be used. */
export async function readNotesFile(file: File): Promise<{ text: string } | { error: string }> {
  const document = /\.(pdf|docx)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (document) return readDocumentFile(file, document as 'pdf' | 'docx');
  if (!/\.(md|markdown|txt)$/i.test(file.name)) {
    return { error: `${file.name} isn't a .md, .txt, .pdf or .docx file. For Google Docs, download it as .docx first; otherwise paste its text instead.` };
  }
  if (file.size > MAX_SOURCE_BYTES) {
    return { error: `${file.name} is ${Math.ceil(file.size / 1024)} KB; the limit is 100 KB.` };
  }
  const raw = await file.text();
  if (raw.includes('\u0000')) return { error: `${file.name} doesn't look like a text file.` };
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return { error: `${file.name} is empty.` };
  return { text };
}

/** PDF and Word text is pulled out in the browser; the notes limit applies to the text. */
async function readDocumentFile(file: File, kind: 'pdf' | 'docx'): Promise<{ text: string } | { error: string }> {
  if (file.size > MAX_DOCUMENT_BYTES) {
    return { error: `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the limit for .${kind} files is 10 MB.` };
  }
  let text: string;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    text = kind === 'pdf' ? await readPdfText(bytes) : await readDocxText(bytes);
  } catch (err) {
    if (err instanceof FileTextError) return { error: `${file.name} ${err.message}.` };
    return { error: `Couldn't read ${file.name}. Paste its text instead.` };
  }
  if (!text.trim()) {
    return {
      error:
        kind === 'pdf'
          ? `${file.name} has no text layer (a scan or images). BlankLearn doesn't do OCR; paste the text instead.`
          : `${file.name} has no text.`
    };
  }
  if (byteLength(text) > MAX_SOURCE_BYTES) {
    return { error: `${file.name} has ${Math.ceil(byteLength(text) / 1024)} KB of text; the limit is 100 KB. Split it or paste a part.` };
  }
  return { text };
}

/**
 * Notes from a file with no heading get the file name (without extension) as a top heading,
 * so the saved set is titled after the file (issue #20). Notes with a heading are unchanged.
 */
export function withFileTitle(text: string, fileName: string): string {
  if (text.split('\n').some((line) => /^#{1,6}\s+\S/.test(line.trim()))) return text;
  // Drop Markdown and math markers so the name can't start emphasis, code or a $…$ span.
  const name = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[\\`*_$<>[\]{}|#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return text;
  const titled = `# ${name}\n\n${text}`;
  return byteLength(titled) > MAX_SOURCE_BYTES ? text : titled;
}

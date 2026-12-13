/** Local notes-file extraction: the same rules for new sets and AI references. */


export const MAX_SOURCE_BYTES = 100 * 1024;
/** Largest .pdf or .docx accepted; the extracted text still has to fit the notes limit. Lives here, not in fileText.ts, so the parser loads only when a document is opened. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Text-file bytes as text. A BOM names UTF-16 (Notepad's old default);
 * otherwise strict UTF-8, falling back to Windows-1252 for the ANSI files
 * older Windows editors still save, instead of replacing their accents.
 */
export function decodeTextFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Read a dropped or picked notes file as text, or explain why it can't be used. */
export async function readNotesFile(file: File): Promise<{ text: string } | { error: string }> {
  const document = /\.(pdf|docx)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (document) return readDocumentFile(file, document as 'pdf' | 'docx');
  if (!/\.(md|markdown|txt)$/i.test(file.name)) {
    return { error: `${file.name} isn't a .md, .txt, .pdf or .docx file. For Google Docs, download it as .docx first; otherwise paste its text instead.` };
  }
  // UTF-16 takes two bytes a character, so the raw size may be double the
  // text's; the limit below applies to the decoded text.
  if (file.size > MAX_SOURCE_BYTES * 2) {
    return { error: `${file.name} is ${Math.ceil(file.size / 1024)} KB; the limit is 100 KB.` };
  }
  const raw = decodeTextFile(new Uint8Array(await file.arrayBuffer()));
  if (raw.includes('\u0000')) return { error: `${file.name} doesn't look like a text file.` };
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return { error: `${file.name} is empty.` };
  if (byteLength(text) > MAX_SOURCE_BYTES) {
    return { error: `${file.name} has ${Math.ceil(byteLength(text) / 1024)} KB of text; the limit is 100 KB. Split it or paste a part.` };
  }
  return { text };
}

/** PDF and Word text is pulled out in the browser; the notes limit applies to the text. */
async function readDocumentFile(file: File, kind: 'pdf' | 'docx'): Promise<{ text: string } | { error: string }> {
  if (file.size > MAX_DOCUMENT_BYTES) {
    return { error: `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the limit for .${kind} files is 10 MB.` };
  }
  let text: string;
  // The PDF and Word parser loads on first use, keeping it out of the first download.
  let FileTextErrorCtor: typeof import('./fileText').FileTextError | undefined;
  try {
    const { FileTextError, readDocxText, readPdfText } = await import('./fileText');
    FileTextErrorCtor = FileTextError;
    const bytes = new Uint8Array(await file.arrayBuffer());
    text = kind === 'pdf' ? await readPdfText(bytes) : await readDocxText(bytes);
  } catch (err) {
    if (FileTextErrorCtor && err instanceof FileTextErrorCtor) return { error: `${file.name} ${err.message}.` };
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
  // A heading-shaped line inside a code fence is code, not the notes' heading.
  let fence: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      const run = f[1] as string;
      if (fence === null) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    if (fence === null && /^#{1,6}\s+\S/.test(line)) return text;
  }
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

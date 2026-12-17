import type { BlankMetadata } from '../core/types';
import { buildBlankLookup, PLACEHOLDER_SOURCE } from './placeholder';

export type ExpectedByBlankId = Readonly<Record<string, string>>;

/** Escape only the answer sequences Anki would parse as cloze syntax. */
export function sanitizeClozeAnswer(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/::/g, ':&#58;')
    .replace(/\{(?=\{)/g, '&#123;')
    .replace(/\}(?=\}|$)/g, '&#125;');
}

/** The learner's own `{{c1::...}}` text must show as text, not become a nested deletion (#373). */
const escapeLiteralCloze = (text: string) => text.replace(/\{(?=\{)/g, '&#123;').replace(/\}(?=\}|$)/g, '&#125;');

/**
 * Build Anki cloze text from public exercise data alone.
 *
 * Before grading there are (by design) no answers available, so each blank
 * becomes `{{cN::____}}`. After grading, pass the expected answers from the
 * grade response and each blank carries its correct text:
 * `{{cN::mitochondria}}`.
 */
export function buildAnkiClozeText(
  clozeMarkdown: string,
  blanks: readonly BlankMetadata[],
  expectedByBlankId: ExpectedByBlankId = {}
): string {
  const lookup = buildBlankLookup(clozeMarkdown, blanks);
  const numberByBlankId = new Map(blanks.map((blank, i) => [blank.blankId, i + 1]));
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  let fallback = blanks.length;

  return escapeLiteralCloze(clozeMarkdown).replace(pattern, (token) => {
    const meta = lookup.get(token);
    if (!meta) return token;
    const n = numberByBlankId.get(meta.blankId) ?? ++fallback;
    const expected = expectedByBlankId[meta.blankId];
    const content = expected ? sanitizeClozeAnswer(expected) : '';
    return `{{c${n}::${content || '____'}}}`;
  });
}

/**
 * Tab-separated deck lines: cloze front, answer back (blank before grading),
 * and a stable `BlankLearn` tag. Importable into Anki as cloze notes when the
 * front column is mapped to the Cloze field.
 */
export function buildAnkiTsv(
  clozeMarkdown: string,
  blanks: readonly BlankMetadata[],
  expectedByBlankId: ExpectedByBlankId = {}
): string {
  const front = buildAnkiClozeText(clozeMarkdown, blanks, expectedByBlankId)
    .replace(/\t/g, ' ')
    .replace(/\r?\n/g, '<br>');
  const back = blanks
    .map((blank) => sanitizeClozeAnswer(expectedByBlankId[blank.blankId] ?? ''))
    .filter(Boolean)
    .join(' · ');
  return `${front}\t${back}\tBlankLearn`;
}

/** Revoke after the click has had time to start the download; revoking in the same task cancels it in some browsers. */
function releaseSoon(url: string): void {
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTextFile(filename: string, text: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    releaseSoon(url);
    return true;
  } catch {
    return false;
  }
}

/** Download binary content (for example an .apkg) as a file. */
export function downloadBytesFile(filename: string, bytes: Uint8Array, mime = 'application/octet-stream'): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([bytes as BlobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    releaseSoon(url);
    return true;
  } catch {
    return false;
  }
}

/** Copy text, preferring the async Clipboard API with a textarea fallback. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea path
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

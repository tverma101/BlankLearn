import type { BlankMetadata } from '../core/types';
import { buildBlankLookup, placeholderTokens, PLACEHOLDER_SOURCE } from './placeholder';

export type ExpectedByBlankId = Readonly<Record<string, string>>;

/** Anki cloze content cannot safely contain braces; strip them defensively. */
export function sanitizeClozeAnswer(value: string): string {
  return value.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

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
  const tokens = placeholderTokens(clozeMarkdown);
  const ordinalByToken = new Map(tokens.map((token, i) => [token.token, i + 1]));
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  let fallback = 0;

  return clozeMarkdown.replace(pattern, (token) => {
    const meta = lookup.get(token);
    const n = ordinalByToken.get(token) ?? meta?.blankId ?? ++fallback;
    const expected = meta ? expectedByBlankId[meta.blankId] : undefined;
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
    URL.revokeObjectURL(url);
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

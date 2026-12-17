import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { BlankMetadata } from '../core/types';

/** Exact token shape produced by the core engine, e.g. `⟦BL000001⟧`. */
export const PLACEHOLDER_SOURCE = '⟦BL(\\d{6})⟧';

export type BlankToken = {
  /** Full token as it appears in clozeMarkdown, e.g. `⟦BL000001⟧`. */
  token: string;
  /** Code inside the brackets, e.g. `BL000001`. */
  code: string;
  /** Six digits inside the brackets. */
  digits: string;
  /** Numeric value of the digits (1-based in practice). */
  index: number;
};

export type TextPart = { type: 'text'; value: string };
export type BlankPart = { type: 'blank' } & BlankToken;
export type TokenizedPart = TextPart | BlankPart;

/**
 * Split a plain string into text and blank-token parts.
 * Pure and framework-free so it can be unit-tested without a DOM.
 */
export function tokenizeText(value: string): TokenizedPart[] {
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  const parts: TokenizedPart[] = [];
  let last = 0;
  for (const match of value.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ type: 'text', value: value.slice(last, at) });
    const digits = match[1];
    parts.push({ type: 'blank', token: match[0], code: `BL${digits}`, digits, index: Number.parseInt(digits, 10) });
    last = at + match[0].length;
  }
  if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
  if (parts.length === 0) parts.push({ type: 'text', value });
  return parts;
}

/** Every placeholder token in `clozeMarkdown`, in document order (deduplicated). */
export function placeholderTokens(markdown: string): BlankToken[] {
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  const seen = new Set<string>();
  const tokens: BlankToken[] = [];
  for (const match of markdown.matchAll(pattern)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    const digits = match[1];
    tokens.push({ token: match[0], code: `BL${digits}`, digits, index: Number.parseInt(digits, 10) });
  }
  return tokens;
}

function digitsOfBlankId(blankId: string): string | null {
  const withBl = blankId.match(/BL(\d{6})/);
  if (withBl) return withBl[1];
  const trailing = blankId.match(/(\d+)\s*$/);
  if (!trailing) return null;
  const n = Number.parseInt(trailing[1], 10);
  return Number.isFinite(n) ? String(n).padStart(6, '0') : null;
}

/**
 * Map each placeholder token in the Markdown to its BlankMetadata.
 *
 * The documented contract guarantees the token count equals the blank count,
 * but the exact `blankId` spelling is a server/core detail. Resolution is
 * therefore defensive, in order:
 *   1. `blankId` exactly equals the token code (`BL000001`)
 *   2. `blankId` ends in the same number (`blank-1`, `b1`, …)
 *   3. ordinal fallback only for non-numeric foreign blank ids; numeric-id
 *      exercises never use it, so literal user text shaped like a placeholder
 *      cannot accidentally become an input.
 * Answers are always keyed by the metadata `blankId` verbatim, so grading
 * replays against the server's own identifiers.
 */
export function buildBlankLookup(
  clozeMarkdown: string,
  blanks: readonly BlankMetadata[]
): Map<string, BlankMetadata> {
  const lookup = new Map<string, BlankMetadata>();
  const tokens = placeholderTokens(clozeMarkdown);
  const hasNumericIds = blanks.some((blank) => digitsOfBlankId(blank.blankId) !== null);
  tokens.forEach((token, ordinal) => {
    const exact = blanks.find((b) => b.blankId === token.code);
    const byNumber = exact ?? blanks.find((b) => digitsOfBlankId(b.blankId) === token.digits);
    const meta = byNumber ?? (hasNumericIds ? undefined : blanks[ordinal]);
    if (meta) lookup.set(token.token, meta);
  });
  return lookup;
}

export function blankForToken(
  lookup: Map<string, BlankMetadata>,
  token: BlankToken
): BlankMetadata | undefined {
  return lookup.get(token.token);
}

const NEVER_TRANSFORM_TAGS = new Set(['code', 'pre', 'input', 'textarea', 'script', 'style', 'noscript']);

function isTextBearingElement(element: ReactElement): boolean {
  const type = element.type;
  if (typeof type === 'string') {
    if (NEVER_TRANSFORM_TAGS.has(type)) return false;
    const className = (element.props as { className?: unknown }).className;
    // Rehype-KaTeX output must never be walked into.
    if (typeof className === 'string' && /(^|\s)katex(\s|$)/.test(className)) return false;
    return true;
  }
  // Already-rendered blank inputs (function components) are left alone.
  const props = element.props as Record<string, unknown>;
  if (props['data-blank-input'] !== undefined) return false;
  return false;
}

/**
 * Recursively replace placeholder tokens inside rendered Markdown children
 * with `renderBlank(part)` nodes.
 *
 * - Strings are split on exact `⟦BLnnnnnn⟧` tokens.
 * - Arrays are mapped recursively.
 * - Text-bearing elements are cloned with transformed children, so tokens
 *   nested in <strong>/<em>/<a> still become inputs.
 * - <code>, <pre>, form elements and KaTeX subtrees are never entered.
 * - No raw HTML is ever produced; this only rearranges React nodes that
 *   react-markdown already created with `skipHtml`.
 */
export function transformChildren(
  children: ReactNode,
  renderBlank: (part: BlankToken) => ReactNode,
  tokenize: (value: string) => TokenizedPart[] = tokenizeText
): ReactNode {
  if (typeof children === 'string') {
    const parts = tokenize(children);
    if (parts.length === 1 && parts[0].type === 'text') return children;
    return parts.map((part, i) =>
      part.type === 'text' ? part.value : withKey(renderBlank(part), i)
    );
  }
  if (Array.isArray(children)) {
    return children.map((child) => transformChildren(child, renderBlank, tokenize));
  }
  if (isValidElement(children)) {
    if (!isTextBearingElement(children)) return children;
    const childProps = children.props as { children?: ReactNode };
    if (childProps.children === undefined || childProps.children === null) return children;
    const transformed = transformChildren(childProps.children, renderBlank, tokenize);
    return cloneElement(children, undefined, transformed);
  }
  return children;
}

function withKey(node: ReactNode, index: number): ReactNode {
  if (isValidElement(node) && (node as ReactElement).key === null) {
    return cloneElement(node as ReactElement, { key: `blank-${index}` });
  }
  return node;
}

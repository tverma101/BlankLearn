import type { SourceRange } from './types.js';

/**
 * Detect a YAML (`---`) or TOML (`+++`) front matter block at the very start
 * of the document. remark is not configured with a front-matter plugin, so
 * without this pre-scan the block is parsed as a setext heading or paragraph
 * and its metadata becomes blankable prose. A closing delimiter must arrive
 * within a small bounded window, and the body must contain at least one
 * metadata-shaped key (or TOML table/entry). A horizontal-rule-delimited
 * lesson therefore stays prose instead of being swallowed.
 */
function looksLikeYamlFrontMatterBody(lines: readonly string[]): boolean {
  let keys = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    // YAML list items and indented continuations are part of a metadata
    // value; only explicit `key:` lines make the block metadata-shaped.
    if (/^\s*-\s+\S/.test(line)) continue;
    if (/^\s+\S/.test(line)) continue;
    if (!/^(?:"[^"]+"|'[^']+'|[A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*.*$/.test(line)) {
      return false;
    }
    keys += 1;
  }
  return keys > 0;
}

function looksLikeTomlFrontMatterBody(lines: readonly string[]): boolean {
  let entries = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^\[\[[^\]]+\]\]$/.test(trimmed) || /^\[[^\]]+\]$/.test(trimmed)) {
      entries += 1;
      continue;
    }
    if (/^[A-Za-z0-9_.-]+\s*=\s*.+$/.test(trimmed)) {
      entries += 1;
      continue;
    }
    if (/^\s+\S/.test(line)) continue;
    return false;
  }
  return entries > 0;
}

function looksLikeFrontMatterBody(opener: '---' | '+++', lines: readonly string[]): boolean {
  return opener === '+++' ? looksLikeTomlFrontMatterBody(lines) : looksLikeYamlFrontMatterBody(lines);
}

export function detectFrontMatterRange(source: string): SourceRange | null {
  const MAX_FRONT_MATTER_LINES = 200;
  const MAX_FRONT_MATTER_CHARS = 16 * 1024;
  const lineStart = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const firstBreak = source.indexOf('\n', lineStart);
  const firstEnd = firstBreak === -1 ? source.length : firstBreak;
  const opener = source.slice(lineStart, firstEnd).replace(/\r$/, '');
  if (opener !== '---' && opener !== '+++') return null;
  if (firstBreak === -1) return null;

  let pos = firstBreak + 1;
  let lines = 0;
  const bodyLines: string[] = [];
  while (pos <= source.length && lines < MAX_FRONT_MATTER_LINES && pos - lineStart <= MAX_FRONT_MATTER_CHARS) {
    const nextBreak = source.indexOf('\n', pos);
    const lineEnd = nextBreak === -1 ? source.length : nextBreak;
    const line = source.slice(pos, lineEnd).replace(/\r$/, '');
    if (line === opener) {
      // A bare delimiter pair is a horizontal-rule lesson unless the body
      // actually looks like YAML/TOML metadata. This keeps `---` dividers
      // and their instructional prose from being skipped.
      if (!looksLikeFrontMatterBody(opener, bodyLines)) return null;
      return { start: 0, end: nextBreak === -1 ? source.length : nextBreak + 1 };
    }
    bodyLines.push(line);
    lines += 1;
    if (nextBreak === -1) break;
    pos = nextBreak + 1;
  }
  return null;
}

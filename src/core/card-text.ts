/**
 * Text normalization shared by card identity, definition recognition and
 * extraction safety checks. Keep this module dependency-free so every card
 * layer can use the same definition of "plain text".
 */

export const stripEmphasis = (s: string) =>
  s
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2');

export const plain = (s: string) => stripEmphasis(s).replace(/\s+/g, ' ').trim();

/** Markdown image syntax is visual content, not typeable answer text. */
export const stripMarkdownImages = (s: string) =>
  s.replace(/!\[[^\]]*\]\([^)\s]+(?:\s+["'][^"']*["'])?\)/g, ' ');


export const wordsIn = (s: string) => plain(s).split(' ').filter(Boolean);

/** Card text on one line. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Learner-supplied card text with its whitespace collapsed, except inside a fenced code block, where line breaks matter. */
export const clean = (s: string) =>
  s.includes('```')
    ? s
        .split(/(?:^|\n)[ \t]*(```[^\n`]*\n[\s\S]*?\n[ \t]*```)[ \t]*(?=\n|$)/)
        .map((part, i) => (i % 2 ? part : oneLine(part)))
        .filter(Boolean)
        .join('\n')
    : oneLine(s);

/** Markup that cannot be the prose content of an inferred card. */
export const hasUnsafe = (s: string) => /`|\$|https?:\/\/|<[a-z/]/i.test(s);

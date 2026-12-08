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

export const wordsIn = (s: string) => plain(s).split(' ').filter(Boolean);

/** Collapse whitespace for learner-supplied card text. */
export const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Markup that cannot be the prose content of an inferred card. */
export const hasUnsafe = (s: string) => /`|\$|https?:\/\/|<[a-z/]/i.test(s);

import type { ModeCard } from './games';

/** Plain words from the learner's own cards, for the pictures on the mode tiles. */
export type TileCard = { term: string; definition: string };

/** Shown until the learner has enough plain cards of their own. */
const SAMPLE: readonly TileCard[] = [
  { term: 'ATP', definition: 'carries energy around the cell' },
  { term: 'Glycolysis', definition: 'splits glucose into two' },
  { term: 'Oxygen', definition: 'takes the last electron' },
  { term: 'Krebs cycle', definition: 'releases carbon dioxide' }
];

/** Room a line takes, in Latin letters: Chinese, Japanese and Korean ones are twice as wide. */
export const lineWidth = (text: string): number => [...text].reduce((n, c) => n + (c.codePointAt(0)! >= 0x1100 && c.codePointAt(0)! < 0x1f000 && !(c >= '\u2000' && c <= '\u206f') ? 2 : 1), 0);

/** As much of the text as fits, in whole words where it can. */
export function fitLine(text: string, room: number): string {
  if (lineWidth(text) <= room) return text;
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (lineWidth(next) > room) break;
    line = next;
  }
  if (line) return line.replace(/[,;:–—-]$/, '');
  for (const letter of text) {
    if (lineWidth(line + letter) > room - 1) break;
    line += letter;
  }
  return `${line}…`;
}

/** The text over `count` lines, each as full as fits. */
export function breakLines(text: string, room: number, count: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest && lines.length < count) {
    const line = fitLine(rest, room);
    lines.push(line);
    rest = line.endsWith('…') ? '' : rest.slice(line.length).replace(/^[\s,;:–—-]+/, '');
  }
  return lines;
}

/** Card text as plain words, or null when it holds math, code or a picture. */
const plain = (text: string): string | null => {
  if (/[$`\\\n<>|]|!\[/.test(text)) return null;
  return text.replace(/\*\*|__|[*_~]/g, '').replace(/\s+/g, ' ').trim() || null;
};

/** Whether a card is plain, and its term short enough, to be drawn. */
export const isDrawable = (card: ModeCard): boolean => {
  const term = plain(card.term);
  return term !== null && lineWidth(term) <= 14 && plain(card.definition) !== null && !/_{2,}/.test(card.definition);
};

/** Four plain cards with short terms, in the set's order; the sample's when the set has too few. */
export function tileCards(cards: readonly ModeCard[]): readonly TileCard[] {
  const own: TileCard[] = [];
  for (const card of cards) {
    const term = plain(card.term);
    const definition = plain(card.definition);
    if (!isDrawable(card) || !term || !definition || own.some((c) => c.term === term)) continue;
    own.push({ term, definition });
    if (own.length === 4) break;
  }
  return own.length >= 3 ? own : SAMPLE;
}

/** Two of the terms that cross on a shared letter, for the crossword; one alone when none do. */
export function crossing(cards: readonly TileCard[]): { across: string; down: string; at: readonly [across: number, down: number] | null } {
  const letters = cards.map((c) => c.term.toLocaleUpperCase().replace(/[^\p{L}\p{N}]/gu, '')).filter((w) => w.length > 1);
  const byFit = [...letters].sort((a, b) => Math.abs(a.length - 6) - Math.abs(b.length - 6));
  for (const across of byFit) {
    for (const down of letters) {
      if (down === across) continue;
      for (let i = 1; i < Math.min(across.length, 6); i++) {
        const j = down.indexOf(across[i]!);
        if (j >= 0) return { across, down, at: [i, j] };
      }
    }
  }
  return { across: byFit[0] ?? 'OXYGEN', down: '', at: null };
}

/** The longest one-word term in two to four pieces, for Assemble. */
export function pieces(cards: readonly TileCard[]): string[] {
  const word = cards
    .map((c) => c.term)
    .filter((t) => /^[\p{L}\p{N}-]+$/u.test(t) && lineWidth(t) === t.length && t.length > 3)
    .sort((a, b) => b.length - a.length)[0] ?? 'Glycolysis';
  const count = Math.min(4, Math.max(2, Math.ceil(word.length / 3)));
  const out: string[] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const size = Math.ceil((word.length - at) / (count - i));
    out.push(word.slice(at, at + size));
    at += size;
  }
  return out;
}

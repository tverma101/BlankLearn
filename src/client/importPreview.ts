import { parseImport, usableImportCards, type CardPair, type ImportOptions } from './cardIO';

export type ImportPreviewInput = { text: string; options: ImportOptions; existing?: readonly CardPair[]; room?: number };
export function buildImportPreview({ text, options, existing, room }: ImportPreviewInput) {
  const parsed = parseImport(text, options);
  const usable = usableImportCards(parsed.cards, existing);
  const count = usable.cards.length;
  // Rejected imports need only the six visible samples, not a clone of
  // every card across the worker boundary. Still report exact totals.
  const cards = room !== undefined && count > room ? usable.cards.slice(0, 6) : usable.cards;
  return { cards, count, skipped: parsed.skipped + usable.dropped };
}

import { parseImport, usableImportCards, type CardPair, type ImportOptions } from './cardIO';

export type ImportPreviewInput = { text: string; options: ImportOptions; existing?: readonly CardPair[] };
export function buildImportPreview({ text, options, existing }: ImportPreviewInput) {
  const parsed = parseImport(text, options);
  const usable = usableImportCards(parsed.cards, existing);
  return { cards: usable.cards, skipped: parsed.skipped + usable.dropped };
}

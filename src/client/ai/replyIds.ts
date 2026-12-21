import { internalRoute } from './chat';

/** A saved thing a reply may name: its id, what the learner calls it, and its address. */
export type ReplyItem = { title: string; href: string };

/** An in-app address with an item id in it: "#/set/<id>", "#/quiz/<id>/…". */
const ITEM_ADDRESS = /^#\/(?:set|note|quiz|deck|folder)\/([^/\s]+)/;
/** A list row that only names an id: "- Folder: `ab12cd34`". */
const ID_ROW = /^\s*[-*+]\s+[^:`\n]{0,40}:\s*`?([^`\s]+)`?\s*$/;
/** A heading such as "IDs for reference:" or "** IDs:**", however the bold came out. */
const IDS_HEADING = /^[\s#>*_]*(?:item\s+)?ids?(?:\s+for\s+(?:reference|later))?\s*:?[\s*_]*$/i;
const FENCE = /^\s*(```|~~~)/;
const linkText = (title: string) => title.replace(/[[\]]/g, '').trim() || 'Open';

/**
 * Reply text without the ids a model sometimes prints for the learner:
 * an inline code span holding only a saved item's id, or only an in-app
 * address, becomes a link named for the item, and an "IDs for reference"
 * list of nothing but ids is dropped. Only exact matches change, and fenced
 * code is left alone, so real code in a reply is never touched.
 */
export function tidyReplyIds(text: string, items: ReadonlyMap<string, ReplyItem>): string {
  if (!text.includes('`') && !/\bids?\b/i.test(text)) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced || FENCE.test(line)) {
      out.push(line);
      continue;
    }
    if (IDS_HEADING.test(line) && line.trim()) {
      // Drop the heading only when every row under it is an id the app knows.
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++;
      let k = j;
      while (k < lines.length && items.has(ID_ROW.exec(lines[k]!)?.[1] ?? '')) k++;
      const end = k;
      if (end > j && (end === lines.length || !/^\s*[-*+]\s/.test(lines[end]!))) {
        i = end - 1;
        while (out.length && !out[out.length - 1]!.trim()) out.pop();
        continue;
      }
    }
    out.push(
      line.replace(/`([^`\n]+)`/g, (span: string, inner: string) => {
        const value = inner.trim();
        const item = items.get(value);
        if (item) return `[${linkText(item.title)}](${item.href})`;
        const address = internalRoute(value);
        const owner = address ? items.get(ITEM_ADDRESS.exec(address)?.[1] ?? '') : undefined;
        return address && owner ? `[${linkText(owner.title)}](${address})` : span;
      })
    );
  }
  return out.join('\n');
}

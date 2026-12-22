import { internalRoute } from './chat';

/** A saved thing a reply may name: its id, what the learner calls it, and its address. */
export type ReplyItem = { title: string; href: string };

/** An in-app address with an item id in it: "#/set/<id>", "#/quiz/<id>/…". */
const ITEM_ADDRESS = /^#\/(?:set|note|quiz|deck|folder)\/([^/\s]+)/;
/** A list row that only names an id: "- Folder: `ab12cd34`". */
const ID_ROW = /^\s*[-*+]\s+[^:`\n]{0,40}:\s*`?([^`\s]+)`?\s*$/;
/** A heading such as "IDs for reference:" or "** IDs:**", however the bold came out. */
const IDS_HEADING = /^[\s#>*_]*(?:item\s+)?ids?(?:\s+for\s+(?:reference|later))?\s*:?[\s*_]*$/i;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
/** Shaped like an id the app makes: letters and digits, no spaces, with a digit in it. */
const ID_SHAPE = /^(?=[a-z0-9_-]*\d)[a-z0-9_-]{6,40}$/i;
const KIND_WORD: Readonly<Record<string, string>> = { set: 'set', note: 'note', quiz: 'quiz', deck: 'presentation', folder: 'folder' };
const linkText = (title: string) => title.replace(/[[\]]/g, '').trim() || 'Open';

/** "Open quiz", or "Open flashcards" for a set's study mode: an address whose item this browser does not hold. */
function addressLabel(address: string): string | null {
  const [, kind, , mode] = /^#\/(set|note|quiz|deck|folder)\/([^/\s]+)(?:\/([a-z-]+))?/.exec(address) ?? [];
  if (!kind) return null;
  return `Open ${mode ? mode.replace(/-/g, ' ') : KIND_WORD[kind]}`;
}

/**
 * Reply text without the ids a model sometimes prints for the learner:
 * an inline code span holding only a saved item's id, its exact title, or
 * an in-app address becomes a link (named for the item, or "Open quiz" when
 * this browser does not hold it), and an "IDs for reference" list of
 * nothing but ids is dropped. Only exact matches change, and fenced code is
 * left alone, so real code in a reply is never touched.
 */
export function tidyReplyIds(text: string, items: ReadonlyMap<string, ReplyItem>): string {
  if (!text.includes('`') && !/\bids?\b/i.test(text)) return text;
  // A title printed as code links only when exactly one saved thing has it.
  const byTitle = new Map<string, ReplyItem | null>();
  for (const item of items.values()) {
    const key = item.title.trim().toLowerCase();
    if (key) byTitle.set(key, byTitle.has(key) ? null : item);
  }
  const idLike = (value: string) => items.has(value) || ID_SHAPE.test(value);
  const lines = text.split('\n');
  const out: string[] = [];
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const marker = FENCE.exec(line);
    if (fence) {
      // A fence ends only at a marker of the same kind and at least the
      // opening length, without a new language/info string.
      if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = '';
      out.push(line);
      continue;
    }
    if (marker) {
      fence = marker[1]!;
      out.push(line);
      continue;
    }
    if (IDS_HEADING.test(line) && line.trim()) {
      // Drop the heading only when every row under it is an id.
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++;
      let k = j;
      while (k < lines.length && idLike(ID_ROW.exec(lines[k]!)?.[1] ?? '')) k++;
      const end = k;
      if (end > j && (end === lines.length || !/^\s*[-*+]\s/.test(lines[end]!))) {
        i = end - 1;
        while (out.length && !out[out.length - 1]!.trim()) out.pop();
        // At the very start, the blank lines after the list go too.
        if (!out.length) while (i + 1 < lines.length && !lines[i + 1]!.trim()) i++;
        continue;
      }
    }
    out.push(
      line.replace(/`([^`\n]+)`/g, (span: string, inner: string) => {
        const value = inner.trim();
        const item = items.get(value);
        if (item) return `[${linkText(item.title)}](${item.href})`;
        const address = internalRoute(value);
        if (address) {
          const owner = items.get(ITEM_ADDRESS.exec(address)?.[1] ?? '');
          const label = owner ? linkText(owner.title) : addressLabel(address);
          return label ? `[${label}](${address})` : span;
        }
        const titled = byTitle.get(value.toLowerCase());
        if (titled) return `[${linkText(titled.title)}](${titled.href})`;
        // The same name on two things: plain words, not code.
        return titled === null ? value : span;
      })
    );
  }
  return out.join('\n');
}

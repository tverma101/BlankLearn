/**
 * Puts a reply's numbered citations into its Markdown tree. numberCites
 * (citations.ts) leaves a `⟦cite N⟧` token where each citation stood; here a
 * token becomes a chip, the sentence before it becomes the claim it backs, and
 * the block it sits in is followed by a place for the quote. The reply stays
 * one Markdown document, so a citation never breaks a paragraph, list or table.
 */

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, string>; hChildren?: MdNode[] };
};

const TOKEN = /[ \t\n]*⟦cite (\d+)⟧/g;
/** The end of a sentence with more words after it. */
const SENTENCE_END = /[.!?…]["”’')\]]*\s+/g;
const BLOCKS = new Set(['paragraph', 'heading', 'table']);

const element = (hName: string, cites: string, children: MdNode[] = []): MdNode => ({ type: hName, data: { hName, hProperties: { cites } }, children });
const citesOf = (node: MdNode) => node.data?.hProperties?.cites ?? '';
const isChip = (node?: MdNode) => node?.type === 'cite-chip';
const isBlank = (node: MdNode) => node.type === 'text' && !node.value?.trim();

/** Take the tokens out of text no chip can go in (code, math, a link), and say which they were. */
function strip(node: MdNode, found: string[]): void {
  if (node.value) node.value = node.value.replace(TOKEN, (_, n: string) => (found.push(n), ''));
  node.children?.forEach((child) => strip(child, found));
  // Math keeps a second copy of its text for the page.
  node.data?.hChildren?.forEach((child) => strip(child, []));
}

/** Text as text nodes with a chip wherever a token stood. */
function split(value: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const match of value.matchAll(TOKEN)) {
    if (match.index > last) out.push({ type: 'text', value: value.slice(last, match.index) });
    out.push(element('cite-chip', match[1]!));
    last = match.index + match[0].length;
  }
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

/** Take the sentence that ends `out` off it: back to the sentence, line or citation before. */
function takeClaim(out: MdNode[]): MdNode[] {
  const claim: MdNode[] = [];
  while (out.length) {
    const node = out.at(-1)!;
    if (isChip(node) || node.type === 'break') break;
    out.pop();
    if (node.type !== 'text' || !node.value) {
      claim.unshift(node);
      continue;
    }
    const value = node.value;
    const later = claim.some((after) => !isBlank(after));
    const ends = [...value.matchAll(SENTENCE_END)].map((match) => match.index + match[0].length);
    const cut = ends.filter((end) => later || value.slice(end).trim()).at(-1) ?? 0;
    if (value.length > cut) claim.unshift({ type: 'text', value: value.slice(cut) });
    if (cut) {
      out.push({ type: 'text', value: value.slice(0, cut) });
      break;
    }
  }
  // Space at the front stays outside the highlight.
  while (claim[0] && isBlank(claim[0])) out.push(claim.shift()!);
  const first = claim[0];
  const space = first?.type === 'text' ? /^\s+/.exec(first.value ?? '')?.[0] : undefined;
  if (first && space) {
    out.push({ type: 'text', value: space });
    first.value = first.value!.slice(space.length);
  }
  return claim;
}

function wrapClaims(children: MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (let i = 0; i < children.length; i += 1) {
    if (!isChip(children[i])) {
      out.push(children[i]!);
      continue;
    }
    const chips = [children[i]!];
    while (isChip(children[i + 1])) chips.push(children[(i += 1)]!);
    const claim = takeClaim(out);
    if (claim.length) out.push(element('cite-claim', chips.map(citesOf).join(' '), claim), { type: 'text', value: '\u00a0' });
    out.push(...chips);
  }
  return out;
}

/** Turn the tokens under `node` into chips, and return the citations found that still need a place for their quote. */
function walk(node: MdNode): string[] {
  if (!node.children) return [];
  const waiting: string[] = [];
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && child.value) {
      next.push(...split(child.value));
      continue;
    }
    if (!child.children || child.type === 'link' || child.type === 'linkReference') {
      const found: string[] = [];
      strip(child, found);
      next.push(child);
      // A citation inside code or math has no words of its own to mark; after a link it follows the link.
      if (child.children) next.push(...found.map((n) => element('cite-chip', n)));
      continue;
    }
    const found = walk(child);
    const before = next.at(-1);
    if (child.type === 'paragraph' && found.length && before && child.children.every((inner) => isChip(inner) || isBlank(inner))) {
      // A citation on a line of its own belongs to the paragraph above, whose quote place comes last.
      const slot = before.type === 'cite-quote' ? next.pop()! : null;
      const above = next.at(-1)!;
      if (above.type === 'paragraph') {
        above.children = wrapClaims([...(above.children ?? []), ...child.children.filter(isChip)]);
        next.push(element('cite-quote', [slot ? citesOf(slot) : '', ...found].join(' ').trim()));
        continue;
      }
      if (slot) next.push(slot);
    }
    next.push(child);
    if (found.length && BLOCKS.has(child.type)) next.push(element('cite-quote', found.join(' ')));
    else waiting.push(...found);
  }
  const chips = next.filter(isChip).map(citesOf);
  node.children = chips.length ? wrapClaims(next) : next;
  return [...waiting, ...chips];
}

export const remarkCites = () => (tree: MdNode) => {
  walk(tree);
};

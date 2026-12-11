/** The bits of a rendered Markdown element this app reads. */
export type HastNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

const textOf = (node: HastNode | undefined): string =>
  node ? (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join('')) : '';

const languageOf = (classes: unknown): string | null => {
  if (!Array.isArray(classes)) return null;
  const name = classes.find((c): c is string => typeof c === 'string' && c.startsWith('language-'));
  return name ? name.slice('language-'.length) : null;
};

/** The language and text of a `pre` element's code. */
export function fenceOf(node: unknown): { lang: string | null; text: string } {
  const code = (node as HastNode | undefined)?.children?.[0];
  return {
    lang: code?.tagName === 'code' ? languageOf(code.properties?.className) : null,
    text: textOf(code).replace(/\n$/, '')
  };
}

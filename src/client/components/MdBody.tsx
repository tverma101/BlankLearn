import type { ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { CLOZE_GAP } from '../../core/facts';
import { keepMoney } from '../mathText';
import { transformChildren, type TokenizedPart } from '../placeholder';
import { internalRoute } from '../route';
import { Highlight } from './CodeBlock';
import { fenceOf } from './fenceOf';
import Gap, { GAP_TAIL } from './Gap';
import { LocalMarkdownImage } from './MediaImage';

/** Object-replacement character standing in for the cloze gap while Markdown parses.
 * Unlike the public `⟦BLnnnnnn⟧` exercise shape, this sentinel is not text a
 * learner can write accidentally or mistake for an engine placeholder, so
 * literal placeholder-shaped card text stays visible instead of becoming a blank (#372). */
const GAP_TOKEN = '\uFFFC';
const gap = ({ token }: { token: string }) => <Gap tail={token.slice(GAP_TOKEN.length)} />;

/** Split only the internal gap sentinel; real exercise placeholders are not special in card text. */
const tokenizeGaps = (value: string): TokenizedPart[] => {
  const chunks = value.split(GAP_TOKEN);
  if (chunks.length === 1) return [{ type: 'text' as const, value }];
  const parts: TokenizedPart[] = [];
  chunks.forEach((chunk, index) => {
    // The punctuation after a gap goes with it, in its token.
    const tail = index > 0 ? (GAP_TAIL.exec(chunk)?.[0] ?? '') : '';
    if (index > 0) parts.push({ type: 'blank', token: GAP_TOKEN + tail, code: 'GAP', digits: '', index: 0 });
    if (chunk.length > tail.length) parts.push({ type: 'text', value: chunk.slice(tail.length) });
  });
  return parts.length > 0 ? parts : [{ type: 'text' as const, value }];
};
const transformGaps = (children: ReactNode) => transformChildren(children, gap, tokenizeGaps);

type TextProps = { children?: ReactNode };

/** A text-bearing element that swaps gap tokens in its children for blank spans. */
const textComponent = (render: (children: ReactNode) => ReactNode) => ({ children }: TextProps) => render(transformGaps(children));

const components = {
  p: textComponent((children) => <>{children}</>),
  h1: textComponent((children) => <h1>{children}</h1>),
  h2: textComponent((children) => <h2>{children}</h2>),
  h3: textComponent((children) => <h3>{children}</h3>),
  h4: textComponent((children) => <h4>{children}</h4>),
  h5: textComponent((children) => <h5>{children}</h5>),
  h6: textComponent((children) => <h6>{children}</h6>),
  li: textComponent((children) => <li>{children}</li>),
  td: textComponent((children) => <td>{children}</td>),
  th: textComponent((children) => <th>{children}</th>),
  strong: textComponent((children) => <strong>{children}</strong>),
  em: textComponent((children) => <em>{children}</em>),
  a: ({ children, href, title }: TextProps & { href?: string; title?: string }) => {
    const content = transformGaps(children);
    if (!href) return <>{content}</>;
    const route = internalRoute(href);
    if (route) {
      return (
        <a className="app-link" href={route} title={title}>
          {content}
        </a>
      );
    }
    if (href.startsWith('#')) return <>{content}</>;
    return (
      <a href={href} title={title} target="_blank" rel="noreferrer noopener">
        {content}
      </a>
    );
  },
  blockquote: textComponent((children) => <blockquote>{children}</blockquote>),
  del: textComponent((children) => <del>{children}</del>),
  // Never fetched from another site just by showing a card or a choice.
  img: ({ alt, src }: { alt?: string; src?: string }) => LocalMarkdownImage({ src, alt }) ?? <>{alt}</>,
  // Inside buttons and sentences, so code stays an inline element that looks like a block.
  pre: ({ node }: { node?: unknown }) => {
    const { lang, text } = fenceOf(node);
    return (
      <code className="md-code">
        <Highlight code={text} lang={lang} />
      </code>
    );
  }
};

/**
 * One line of card text is never a heading, and a lone symbol is never an
 * empty list or a rule: `#`, `# a comment` and `*` are answers, shown as typed.
 */
const keepSymbols = (text: string) => {
  const line = text.trim();
  if (line.includes('\n')) return text;
  return /^(?:#{1,6}(?:\s|$)|[-+*>]$|([-*_])\1{2,}$|~{3,}$|`{3,}$)/.test(line) ? `\\${line.replace(/^([-*_~`])\1+$/, (run) => [...run].join('\\'))}` : text;
};

/** Markdown and math for card text. Loaded on demand so the first screen stays light. */
export default function MdBody({ children }: { children: string }) {
  const source = keepSymbols(keepMoney(children)).split(CLOZE_GAP).join(GAP_TOKEN);
  return (
    <span className="md">
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]} components={components} urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}>
        {source}
      </ReactMarkdown>
    </span>
  );
}

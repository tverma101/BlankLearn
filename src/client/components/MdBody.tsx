import type { ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { CLOZE_GAP } from '../../core/facts';
import { keepMoney } from '../mathText';
import { transformChildren } from '../placeholder';
import { Highlight } from './CodeBlock';
import { fenceOf } from './fenceOf';
import { LocalMarkdownImage } from './MediaImage';

/** Placeholder token standing in for the cloze gap while Markdown parses, so a gap inside a link or emphasis stays inside it. */
const GAP_TOKEN = '⟦BL000001⟧';
const gap = () => <span className="gap" role="img" aria-label="blank" />;

type TextProps = { children?: ReactNode };

/** A text-bearing element that swaps gap tokens in its children for blank spans. */
const textComponent = (render: (children: ReactNode) => ReactNode) => ({ children }: TextProps) => render(transformChildren(children, gap));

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
    const content = transformChildren(children, gap);
    return href ? (
      <a href={href} title={title}>
        {content}
      </a>
    ) : (
      <>{content}</>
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

/** Markdown and math for card text. Loaded on demand so the first screen stays light. */
export default function MdBody({ children }: { children: string }) {
  const source = keepMoney(children).split(CLOZE_GAP).join(GAP_TOKEN);
  return (
    <span className="md">
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]} components={components} urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}>
        {source}
      </ReactMarkdown>
    </span>
  );
}

import type { ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { CLOZE_GAP } from '../../core/facts';
import { keepMoney } from '../mathText';
import { Highlight } from './CodeBlock';
import { fenceOf } from './fenceOf';

const components = {
  p: ({ children }: { children?: ReactNode }) => <>{children}</>,
  // Never fetched from another site just by showing a card or a choice.
  img: ({ alt }: { alt?: string }) => <>{alt}</>,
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
  const parts = keepMoney(children).split(CLOZE_GAP);
  return (
    <span className="md">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span className="gap" role="img" aria-label="blank" />}
          {part.trim() ? (
            <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>
              {part}
            </ReactMarkdown>
          ) : (
            part
          )}
        </span>
      ))}
    </span>
  );
}

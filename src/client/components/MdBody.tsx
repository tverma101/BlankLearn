import type { ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { CLOZE_GAP } from '../../core/facts';

const components = { p: ({ children }: { children?: ReactNode }) => <>{children}</> };

/** Markdown and math for card text. Loaded on demand so the first screen stays light. */
export default function MdBody({ children }: { children: string }) {
  const parts = children.split(CLOZE_GAP);
  return (
    <span className="md">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span className="gap" role="img" aria-label="blank" />}
          {part && (
            <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>
              {part}
            </ReactMarkdown>
          )}
        </span>
      ))}
    </span>
  );
}

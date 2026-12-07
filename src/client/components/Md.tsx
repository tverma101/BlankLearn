import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { CLOZE_GAP } from '../../core/facts';

const components = { p: ({ children }: { children?: ReactNode }) => <>{children}</> };

/** Inline Markdown for card text: emphasis and math, with the cloze gap drawn as a blank. */
export default function Md({ children }: { children: string }) {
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

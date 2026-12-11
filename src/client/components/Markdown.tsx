import { useMemo, type ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { internalRoute } from '../ai/chat';
import { aiMarkdown } from '../mathText';
import Fence from './Fence';
import { MarkdownSourceContext } from './visuals/context';

const components = {
  // Links into the app become buttons that open that screen here; anything else opens in a new tab.
  a: ({ children, href }: { children?: ReactNode; href?: string }) => {
    const route = internalRoute(href);
    if (route) {
      return (
        <a className="app-link" href={route}>
          {children}
          <span aria-hidden="true"> →</span>
        </a>
      );
    }
    if (href?.startsWith('#')) return <>{children}</>;
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  // A picture on another site would be fetched from there just by reading the
  // reply, telling that site so; the learner decides by opening it.
  img: ({ src, alt }: { src?: string; alt?: string }) => (
    <a href={src} target="_blank" rel="noreferrer noopener">
      {alt || 'Picture'}
    </a>
  ),
  pre: Fence
};

const withImages = { ...components, img: 'img' as const };

/**
 * Markdown written by the learner or their AI: GitHub tables, code, math, safe
 * links and visuals. `live` marks a reply that is still streaming in; `images`
 * loads pictures, for the learner's own notes.
 */
export default function Markdown({ text, live = false, images = false }: { text: string; live?: boolean; images?: boolean }) {
  const source = useMemo(() => ({ text: aiMarkdown(text), live }), [text, live]);
  return (
    <MarkdownSourceContext.Provider value={source}>
      <div className="chat-md">
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={images ? withImages : components}>
          {source.text}
        </ReactMarkdown>
      </div>
    </MarkdownSourceContext.Provider>
  );
}

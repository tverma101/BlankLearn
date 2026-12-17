import { useMemo, type ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { internalRoute } from '../ai/chat';
import { aiMarkdown } from '../mathText';
import Fence from './Fence';
import { LocalMarkdownImage } from './MediaImage';
import { MarkdownSourceContext } from './visuals/context';

type PositionedNode = {
  type?: string;
  tagName?: string;
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
  properties?: Record<string, unknown>;
  children?: PositionedNode[];
};

const POSITIONED_BLOCKS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'blockquote']);

const markdownSourcePositions = () => (tree: PositionedNode) => {
  const walk = (node: PositionedNode) => {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (
      node.type === 'element' &&
      node.tagName !== undefined &&
      POSITIONED_BLOCKS.has(node.tagName) &&
      start !== undefined &&
      end !== undefined
    ) {
      node.properties ??= {};
      node.properties['data-source-start'] = start;
      node.properties['data-source-end'] = end;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
};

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
  // The learner's own stored pictures are local data, shown wherever the
  // Markdown is. A picture on another site would be fetched from there just
  // by reading the reply, telling that site so; the learner decides by
  // opening it (images: true, in their own notes).
  img: ({ src, alt }: { src?: string; alt?: string }) => {
    const local = LocalMarkdownImage({ src, alt });
    if (local) return local;
    return (
      <a href={src} target="_blank" rel="noreferrer noopener">
        {alt || 'Picture'}
      </a>
    );
  },
  pre: Fence
};

const withImages = {
  ...components,
  img: ({ src, alt }: { src?: string; alt?: string }) => LocalMarkdownImage({ src, alt }) ?? <img src={src} alt={alt} />
};

/**
 * Markdown written by the learner or their AI: GitHub tables, code, math, safe
 * links and visuals. `live` marks a reply that is still streaming in; `images`
 * loads pictures, for the learner's own notes.
 */
export default function Markdown({ text, live = false, images = false, sourcePositions = false }: { text: string; live?: boolean; images?: boolean; sourcePositions?: boolean }) {
  const source = useMemo(() => ({ text: aiMarkdown(text), live }), [text, live]);
  return (
    <MarkdownSourceContext.Provider value={source}>
      <div className="chat-md">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={sourcePositions ? [rehypeKatex, markdownSourcePositions] : [rehypeKatex]}
          components={images ? withImages : components}
          urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}
        >
          {source.text}
        </ReactMarkdown>
      </div>
    </MarkdownSourceContext.Provider>
  );
}

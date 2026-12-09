import type { ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { cardsFromReply, internalRoute } from '../ai/chat';

type HastNode = { type?: string; tagName?: string; value?: string; properties?: { className?: unknown }; children?: HastNode[] };

const textOf = (node: HastNode | undefined): string =>
  node ? (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join('')) : '';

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
  // A ```cards block reads as a two-column table, not raw pipes.
  pre: ({ children, node }: { children?: ReactNode; node?: unknown }) => {
    const code = (node as HastNode | undefined)?.children?.[0];
    const classes = code?.properties?.className;
    if (code?.tagName === 'code' && Array.isArray(classes) && classes.includes('language-cards')) {
      const cards = cardsFromReply(`\`\`\`cards\n${textOf(code)}\`\`\``);
      if (cards.length) {
        return (
          <table className="cards-table">
            <tbody>
              {cards.map((c, i) => (
                <tr key={i}>
                  <th scope="row">{c.term}</th>
                  <td>{c.definition}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
    }
    return <pre>{children}</pre>;
  }
};

/** Markdown written by the learner's AI: GitHub tables, math, and safe links. */
export default function Markdown({ text }: { text: string }) {
  return (
    <div className="chat-md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

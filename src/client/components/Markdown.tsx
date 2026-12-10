import { useContext, type ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { cardsFromReply, internalRoute } from '../ai/chat';
import { fenceClosed, visualKind } from '../visuals/specs';
import { MarkdownSourceContext } from './visuals/context';
import VisualBlock from './visuals/VisualBlock';

type HastNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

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
  pre: Pre
};

const languageOf = (classes: unknown): string | null => {
  if (!Array.isArray(classes)) return null;
  const name = classes.find((c): c is string => typeof c === 'string' && c.startsWith('language-'));
  return name ? name.slice('language-'.length) : null;
};

/**
 * Fenced blocks: ```cards reads as a two-column table, not raw pipes, and
 * ```mermaid, ```vega-lite, ```plot and ```stats become visuals. While a
 * reply streams, a visual whose closing fence hasn't arrived waits.
 */
function Pre({ children, node }: { children?: ReactNode; node?: unknown }) {
  const markdown = useContext(MarkdownSourceContext);
  const pre = node as HastNode | undefined;
  const code = pre?.children?.[0];
  const lang = code?.tagName === 'code' ? languageOf(code.properties?.className) : null;
  const kind = visualKind(lang);
  if (kind) {
    const start = pre?.position?.start?.offset;
    const end = pre?.position?.end?.offset;
    const writing = markdown.live && (start === undefined || end === undefined || !fenceClosed(markdown.text.slice(start, end)));
    return <VisualBlock kind={kind} source={textOf(code).replace(/\n$/, '')} writing={writing} />;
  }
  if (lang === 'cards') {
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

/**
 * Markdown written by the learner's AI: GitHub tables, math, safe links and
 * visuals. `live` marks a reply that is still streaming in.
 */
export default function Markdown({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <MarkdownSourceContext.Provider value={{ text, live }}>
      <div className="chat-md">
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>
          {text}
        </ReactMarkdown>
      </div>
    </MarkdownSourceContext.Provider>
  );
}

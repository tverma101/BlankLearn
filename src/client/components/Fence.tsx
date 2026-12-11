import { useContext, type ReactNode } from 'react';
import { cardsFromReply } from '../ai/chat';
import { blockKind, fenceClosed } from '../visuals/specs';
import CodeBlock from './CodeBlock';
import { MarkdownSourceContext } from './visuals/context';
import VisualBlock from './visuals/VisualBlock';
import { fenceOf, type HastNode } from './fenceOf';

/**
 * A fenced block, anywhere Markdown is shown: ```cards reads as a two-column
 * table, ```mermaid, ```plot, ```reaction and the rest become visuals, and
 * anything else is code. While a reply streams, a visual whose closing fence
 * hasn't arrived waits.
 */
export default function Fence({ node, children }: { children?: ReactNode; node?: unknown }) {
  const markdown = useContext(MarkdownSourceContext);
  const { lang, text } = fenceOf(node);
  const { start, end } = (node as HastNode | undefined)?.position ?? {};
  const writing = markdown.live && (start?.offset === undefined || end?.offset === undefined || !fenceClosed(markdown.text.slice(start.offset, end.offset)));
  const kind = blockKind(lang, text, writing);
  if (kind) return <VisualBlock kind={kind} source={text} writing={writing} />;
  if (lang === 'cards') {
    const cards = cardsFromReply(`\`\`\`cards\n${text}\n\`\`\``);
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
  return text ? <CodeBlock code={text} lang={lang} /> : <pre>{children}</pre>;
}

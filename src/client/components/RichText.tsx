import Markdown from './Markdown';
import Md from './Md';

/** Text that needs more than one line to show: code blocks, tables, lists, visuals, display math. */
export const hasBlocks = (text: string) => /\n|```|\$\$/.test(text);
const hasMarkup = (text: string) => /[`$*_~[\]<>\\&]/.test(text);

/** Question and answer text: plain words as they are, anything else as the Markdown it is. */
export default function RichText({ children, inline = false }: { children: string; inline?: boolean }) {
  if (hasBlocks(children) && !inline) return <Markdown text={children} />;
  return hasBlocks(children) || hasMarkup(children) ? <Md>{children}</Md> : <>{children}</>;
}

import { memo, useMemo } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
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
  value?: string;
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
  properties?: Record<string, unknown>;
  children?: PositionedNode[];
};

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

const BARE_ROUTE = /#\/(?:set|note|quiz|deck|folder)\/[A-Za-z0-9_-]+(?:\/[a-z-]+)?/g;
const ROUTE_LABEL: Record<string, string> = { set: 'Open set', note: 'Open note', quiz: 'Open quiz', deck: 'Open presentation', folder: 'Open folder' };

/**
 * A reply that names an app screen as bare text ("Saved set: #/set/ab12/flashcards")
 * gets a link the learner can press instead of a raw hash. Code and existing
 * links are left alone, and only routes the app can open are linked.
 */
const remarkBareRoutes = () => (tree: MdNode) => {
  const walk = (node: MdNode) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    const next: MdNode[] = [];
    for (const child of node.children) {
      if (child.type !== 'text' || !child.value || !child.value.includes('#/')) {
        walk(child);
        next.push(child);
        continue;
      }
      const value = child.value;
      let last = 0;
      for (const match of value.matchAll(BARE_ROUTE)) {
        const href = match[0];
        const at = match.index ?? 0;
        if (!internalRoute(href)) continue;
        if (at > last) next.push({ type: 'text', value: value.slice(last, at) });
        const kind = href.split('/')[1] ?? 'set';
        next.push({ type: 'link', url: href, children: [{ type: 'text', value: ROUTE_LABEL[kind] ?? 'Open' }] });
        last = at + href.length;
      }
      if (last < value.length) next.push({ type: 'text', value: value.slice(last) });
    }
    node.children = next;
  };
  walk(tree);
};

/** Attach source positions to the text the learner can click in a note. */
const markdownSourcePositions = () => (tree: PositionedNode) => {
  const walk = (node: PositionedNode) => {
    if (!node.children || node.tagName === 'pre') return;
    node.children = node.children.map((child) => {
      const start = child.position?.start?.offset;
      const end = child.position?.end?.offset;
      if (child.type === 'text' && child.value?.trim() && start !== undefined && end !== undefined) {
        return {
          type: 'element',
          tagName: 'span',
          properties: { 'data-source-start': start, 'data-source-end': end },
          children: [child]
        };
      }
      walk(child);
      return child;
    });
  };
  walk(tree);
};

const components = {
  // Links into the app become buttons that open that screen here; anything else opens in a new tab.
  a: ({ children, href, id, node, className, 'aria-label': ariaLabel, 'aria-describedby': describedBy }) => {
    // Generated GFM footnotes have their own local anchor targets. Follow them
    // inside this Markdown tree, not via the app's hash router or another copy
    // of the same note (for example the print sheet).
    const reference = node?.properties?.dataFootnoteRef === true;
    const backReference = node?.properties?.dataFootnoteBackref !== undefined;
    if ((reference || backReference) && href?.startsWith('#user-content-fn')) {
      return (
        <a href={href} id={id} className={className}
          data-footnote-ref={reference ? true : undefined}
          data-footnote-backref={backReference ? '' : undefined}
          aria-label={ariaLabel} aria-describedby={describedBy}
          onClick={(event) => {
            event.preventDefault();
            const root = event.currentTarget.closest('.chat-md');
            const target = Array.from(root?.querySelectorAll<HTMLElement>('[id]') ?? [])
              .find((element) => element.id === href.slice(1));
            if (!target) return;
            if (target.tabIndex < 0) target.tabIndex = -1;
            target.focus();
            target.scrollIntoView?.({ block: 'nearest' });
          }}>
          {children}
        </a>
      );
    }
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
} satisfies Components;

const withImages = {
  ...components,
  img: ({ src, alt }: { src?: string; alt?: string }) => LocalMarkdownImage({ src, alt }) ?? <img src={src} alt={alt} />
};

/**
 * Markdown written by the learner or their AI: GitHub tables, code, math, safe
 * links and visuals. `live` marks a reply that is still streaming in; `images`
 * loads pictures, for the learner's own notes.
 */
function Markdown({ text, live = false, images = false, sourcePositions = false }: { text: string; live?: boolean; images?: boolean; sourcePositions?: boolean }) {
  const source = useMemo(() => ({ text: aiMarkdown(text), live }), [text, live]);
  return (
    <MarkdownSourceContext.Provider value={source}>
      <div className="chat-md">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath, remarkBareRoutes]}
          rehypePlugins={sourcePositions && source.text === text ? [rehypeKatex, markdownSourcePositions] : [rehypeKatex]}
          components={images ? withImages : components}
          urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}
        >
          {source.text}
        </ReactMarkdown>
      </div>
    </MarkdownSourceContext.Provider>
  );
}

// A surrounding note interaction (including opening its print sheet) can
// rerender without changing any Markdown input. Keep the existing formatted
// tree so the parser, math plugins and source mapper do not run again.
export default memo(Markdown);

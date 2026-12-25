import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { internalRoute } from '../ai/chat';
import { remarkCites } from '../ai/citeMarkdown';
import { markdownChunks } from '../markdownChunks';
import { aiMarkdown } from '../mathText';
import { citeComponents } from './Cites';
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

/** Attach source positions to the text the learner can click in a note; `base` is where this piece of it starts. */
const markdownSourcePositions = ({ base }: { base: number }) => (tree: PositionedNode) => {
  const walk = (node: PositionedNode) => {
    if (!node.children || node.tagName === 'pre') return;
    node.children = node.children.map((child) => {
      const start = child.position?.start?.offset;
      const end = child.position?.end?.offset;
      if (child.type === 'text' && child.value?.trim() && start !== undefined && end !== undefined) {
        return {
          type: 'element',
          tagName: 'span',
          properties: { 'data-source-start': base + start, 'data-source-end': base + end },
          children: [child]
        };
      }
      walk(child);
      return child;
    });
  };
  walk(tree);
};

/** "- **Term**: what it means" lists become entries with the term standing over its meaning, for a page made to be read. */
const rehypeTerms = () => (tree: PositionedNode) => {
  /** The text holding the colon after the bold word an item opens with, or null when it is any other item. */
  const colon = (item: PositionedNode): PositionedNode | null => {
    const words = (list: PositionedNode[] = []) => list.filter((child) => child.type !== 'text' || child.value?.trim());
    const inside = words(item.children);
    const [term, after] = words(inside[0]?.tagName === 'p' ? inside[0].children : inside);
    if (term?.tagName !== 'strong' || !after) return null;
    const last = term.children?.at(-1);
    if (last?.type === 'text' && /:\s*$/.test(last.value ?? '')) return last;
    return after.type === 'text' && /^\s*[:–—]/.test(after.value ?? '') ? after : null;
  };
  const walk = (node: PositionedNode) => {
    if (node.tagName === 'ul') {
      const items = (node.children ?? []).filter((child) => child.tagName === 'li');
      const colons = items.map(colon);
      if (items.length > 1 && colons.every((text) => text !== null)) {
        node.properties = { ...node.properties, className: ['md-terms'] };
        for (const text of colons) text!.value = text!.value!.replace(/^\s*[:–—]\s*|\s*:\s*$/, '');
        return;
      }
    }
    node.children?.forEach(walk);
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
  // opening its link; notes also offer an explicit inline load button.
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

/** A Markdown URL is not permission to contact its host. Even when the
 * learner opens a persisted note, remote pictures require an explicit click.
 * An approval belongs to this exact URL, not a later edited image. */
// Undefined means interactive reading. Printing supplies only the exact URLs
// explicitly loaded in this note's active read view; it offers no load controls.
const PrintExternalImagesContext = createContext<readonly string[] | undefined>(undefined);

function RemoteNoteImage({ src, alt }: { src?: string; alt?: string }) {
  const [allowed, setAllowed] = useState('');
  const printUrls = useContext(PrintExternalImagesContext);
  let url: URL | undefined;
  try {
    const parsed = src ? new URL(src, typeof document === 'undefined' ? undefined : document.baseURI) : undefined;
    if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) url = parsed;
  } catch {
    // Invalid or unsupported image sources stay as alt text.
  }
  if (!url) return <>{alt || 'Picture'}</>;
  if (printUrls !== undefined) {
    return printUrls.includes(url.href)
      ? <img src={url.href} alt={alt ?? ''} referrerPolicy="no-referrer" />
      : <span>{alt || 'Picture'} (external image not loaded)</span>;
  }
  if (allowed === url.href) return <img data-approved-external-image={url.href} src={url.href} alt={alt ?? ''} referrerPolicy="no-referrer" />;
  const href = url.href;
  return (
    <span>
      {alt || 'Picture'}{' '}
      <button type="button" className="btn btn-link" onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setAllowed(href);
      }}>
        Load external image from {url.host}
      </button>
    </span>
  );
}

const withImages = {
  ...components,
  img: ({ src, alt }: { src?: string; alt?: string }) => LocalMarkdownImage({ src, alt }) ?? <RemoteNoteImage key={src} src={src} alt={alt} />
};

const withCites = { ...components, ...citeComponents } as Components;

const remarkPlugins = [remarkGfm, remarkMath, remarkBareRoutes];
const remarkCited = [...remarkPlugins, remarkCites];

/** One rendered piece, kept while the pieces after it arrive. `base` is null without source positions. */
const Piece = memo(function Piece({ text, base, images, terms = false, cited = false }: { text: string; base: number | null; images: boolean; terms?: boolean; cited?: boolean }) {
  return (
    <ReactMarkdown
      remarkPlugins={cited ? remarkCited : remarkPlugins}
      rehypePlugins={terms ? [rehypeKatex, rehypeTerms] : base === null ? [rehypeKatex] : [rehypeKatex, [markdownSourcePositions, { base }]]}
      components={cited ? withCites : images ? withImages : components}
      urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}
    >
      {text}
    </ReactMarkdown>
  );
});

/**
 * A long note, drawn a piece at a time so the page answers meanwhile. Every
 * piece ends up on the page, so finding, selecting and highlighting text work
 * as ever once `aria-busy` is gone.
 */
function Pieces({ text, positions, images }: { text: string; positions: boolean; images: boolean }) {
  const chunks = useMemo(() => markdownChunks(text), [text]);
  const [shown, setShown] = useState(1);
  const busy = shown < chunks.length;
  useEffect(() => {
    if (!busy) return;
    const next = setTimeout(() => setShown((n) => n + 1), 0);
    return () => clearTimeout(next);
  }, [busy, shown]);
  if (chunks.length === 1) return <Piece text={text} base={positions ? 0 : null} images={images} />;
  return (
    <div aria-busy={busy}>
      {chunks.slice(0, shown).map((chunk) => (
        <div key={chunk.at} className="md-piece">
          <Piece text={chunk.text} base={positions ? chunk.at : null} images={images} />
        </div>
      ))}
    </div>
  );
}

/**
 * Markdown written by the learner or their AI: GitHub tables, code, math, safe
 * links and visuals. `live` marks a reply that is still streaming in; `images`
 * offers explicit remote picture loading, for the learner's own notes; `gradual` draws long text a
 * piece at a time; `terms` sets lists of terms as entries; `cited` shows the
 * tokens numberCites left as numbered chips (inside a CiteContext).
 */
function Markdown({ text, live = false, images = false, sourcePositions = false, gradual = false, terms = false, cited = false, printExternalImages }: { text: string; live?: boolean; images?: boolean; sourcePositions?: boolean; gradual?: boolean; terms?: boolean; cited?: boolean; printExternalImages?: readonly string[] }) {
  const source = useMemo(() => ({ text: aiMarkdown(text), live }), [text, live]);
  const positions = sourcePositions && source.text === text;
  return (
    <MarkdownSourceContext.Provider value={source}>
      <PrintExternalImagesContext.Provider value={printExternalImages}>
        <div className="chat-md">
          {gradual ? <Pieces text={source.text} positions={positions} images={images} /> : <Piece text={source.text} base={positions ? 0 : null} images={images} terms={terms} cited={cited} />}
        </div>
      </PrintExternalImagesContext.Provider>
    </MarkdownSourceContext.Provider>
  );
}

// A surrounding note interaction (including opening its print sheet) can
// rerender without changing any Markdown input. Keep the existing formatted
// tree so the parser, math plugins and source mapper do not run again.
export default memo(Markdown);

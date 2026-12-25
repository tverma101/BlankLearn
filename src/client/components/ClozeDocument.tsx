import { createContext, useContext, useMemo, useRef, type ComponentProps, type ElementType, type JSX } from 'react';
import 'katex/dist/katex.min.css';
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { BlankMetadata, GradeResult, HintLevel } from '../../core/types';
import { keepMoney } from '../mathText';
import { buildBlankLookup, transformChildren, type BlankToken } from '../placeholder';
import { internalRoute } from '../route';
import Fence from './Fence';
import BlankInput, { visualStateFor } from './BlankInput';
import { LocalMarkdownImage } from './MediaImage';

// Remote pictures inside an existing Markdown link must not create nested anchors.
const WithinMarkdownLink = createContext(false);

type ClozeDocumentProps = {
  clozeMarkdown: string;
  blanks: readonly BlankMetadata[];
  answers: Readonly<Record<string, string>>;
  /** Effective per-blank grade result (retrying blanks already excluded). */
  gradeByBlankId: ReadonlyMap<string, GradeResult>;
  hintLevel: HintLevel;
  onAnswerChange: (blankId: string, value: string) => void;
  onEnterNext?: (current: HTMLInputElement) => void;
  /** Edit-blanks mode (UX-1): each blank becomes a chip with a remove button. */
  onRemoveBlank?: (blank: BlankMetadata) => void;
  /** Disables the removal chips while a regenerate runs, so a second removal cannot start from the pre-removal state and overwrite the first. */
  removeBlankDisabled?: boolean;
};

/**
 * Renders clozeMarkdown with react-markdown (raw HTML skipped) and swaps each
 * `⟦BLnnnnnn⟧` text token for an inline <BlankInput>. Text-bearing elements
 * (paragraphs, headings, list items, emphasis, links, table cells…) are
 * overridden to run the recursive placeholder transform over their children;
 * code and KaTeX subtrees are never transformed.
 */
export default function ClozeDocument({
  clozeMarkdown,
  blanks,
  answers,
  gradeByBlankId,
  hintLevel,
  onAnswerChange,
  onEnterNext,
  onRemoveBlank,
  removeBlankDisabled
}: ClozeDocumentProps) {
  const editing = Boolean(onRemoveBlank);
  const source = useMemo(() => keepMoney(clozeMarkdown), [clozeMarkdown]);
  const lookup = useMemo(() => buildBlankLookup(clozeMarkdown, blanks), [clozeMarkdown, blanks]);
  const numberByBlankId = useMemo(() => {
    const map = new Map<string, number>();
    blanks.forEach((blank, i) => map.set(blank.blankId, i + 1));
    return map;
  }, [blanks]);

  // The react-markdown component map must stay referentially stable while the
  // learner types — recreating it per keystroke would remount every input and
  // lose focus/caret. Dynamic values are therefore read through a latest ref.
  const dynamicRef = useRef({ answers, gradeByBlankId, onAnswerChange, onEnterNext, onRemoveBlank, removeBlankDisabled });
  dynamicRef.current = { answers, gradeByBlankId, onAnswerChange, onEnterNext, onRemoveBlank, removeBlankDisabled };

  const components = useMemo<Components>(() => {
    const renderBlank = (part: BlankToken) => {
      const { answers: currentAnswers, gradeByBlankId: currentGrade, onAnswerChange: onChange, onEnterNext: onEnter } =
        dynamicRef.current;
      const meta = lookup.get(part.token);
      if (!meta) return part.token;
      const blankId = meta.blankId;
      const number = numberByBlankId.get(blankId) ?? part.index;
      if (editing) {
        return (
          <span key={`edit-${blankId}`} className="blank-chip">
            <span className="blank-chip-num">{number}</span>
            <button
              type="button"
              className="blank-chip-x"
              aria-label={`Remove blank ${number}`}
              title="Don't blank this"
              disabled={dynamicRef.current.removeBlankDisabled}
              onClick={() => dynamicRef.current.onRemoveBlank?.(meta)}
            >
              ×
            </button>
          </span>
        );
      }
      const result = currentGrade.get(blankId);
      const state = visualStateFor(result?.status);
      const locked = state === 'correct';
      return (
        <BlankInput
          key={`blank-${blankId}-${part.token}`}
          blankId={blankId}
          number={number}
          metadata={meta}
          value={currentAnswers[blankId] ?? ''}
          state={state}
          expected={result && (state !== 'correct' || result.close) ? result.expected : undefined}
          locked={locked}
          hintLevel={hintLevel}
          onChange={onChange}
          onEnterNext={onEnter}
        />
      );
    };

    const textComponent = <T extends keyof JSX.IntrinsicElements>(tag: T) => {
      const Tag = tag as ElementType;
      return function TextComponent({ node: _node, children, ...props }: ComponentProps<T> & ExtraProps) {
        return <Tag {...props}>{transformChildren(children, renderBlank)}</Tag>;
      };
    };

    const ComponentsMap: Components = {
      p: textComponent('p'),
      h1: textComponent('h1'),
      h2: textComponent('h2'),
      h3: textComponent('h3'),
      h4: textComponent('h4'),
      h5: textComponent('h5'),
      h6: textComponent('h6'),
      li: textComponent('li'),
      td: textComponent('td'),
      th: textComponent('th'),
      strong: textComponent('strong'),
      em: textComponent('em'),
      a: ({ node: _node, children, href, title }) => {
        const content = transformChildren(children, renderBlank);
        if (!href) return <>{content}</>;
        const route = internalRoute(href);
        if (route) {
          return (
            <a className="app-link" href={route} title={title}>
              <WithinMarkdownLink.Provider value>{content}</WithinMarkdownLink.Provider>
            </a>
          );
        }
        if (href.startsWith('#')) return <>{content}</>;
        return (
          <a href={href} title={title} target="_blank" rel="noreferrer noopener">
            <WithinMarkdownLink.Provider value>{content}</WithinMarkdownLink.Provider>
          </a>
        );
      },
      // Never auto-fetch external images when opening blanks (including shared sets).
      img: function ClozeImage({ node: _node, src, alt }) {
        const withinLink = useContext(WithinMarkdownLink);
        const local = LocalMarkdownImage({ src, alt });
        if (local) return local;
        if (!src || src.startsWith('#')) return <>{alt}</>;
        if (withinLink) return <>{alt || 'Picture'}</>;
        return (
          <a href={src} target="_blank" rel="noreferrer noopener">
            {alt || 'Picture'}
          </a>
        );
      },
      blockquote: textComponent('blockquote'),
      del: textComponent('del'),
      // Note: `span` is intentionally NOT overridden — rehype-katex emits
      // many spans, and plain Markdown/LaTeX never needs span-level blanks.
      // Code and math are protected territory: render verbatim, no transform.
      code: ({ node: _node, children, ...props }) => <code {...props}>{children}</code>,
      pre: Fence,
      table: ({ node: _node, children, ...props }) => (
        <div className="table-scroll">
          <table {...props}>{children}</table>
        </div>
      )
    };
    return ComponentsMap;
  }, [lookup, numberByBlankId, hintLevel, editing]);

  return (
    <div className={`cloze-document${editing ? ' is-editing' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={components}
        urlTransform={(url) => (url.startsWith('media:') ? url : defaultUrlTransform(url))}
        skipHtml
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}

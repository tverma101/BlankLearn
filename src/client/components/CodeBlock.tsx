import { useMemo, useState, type ReactNode } from 'react';
import { copyText } from '../exportAnki';
import { useNearViewport } from '../useNearViewport';
import { codeName, tokens } from '../highlight';
import '../styles/code.css';

/** Code in colour, as plain spans. */
export function Highlight({ code, lang }: { code: string; lang: string | null }) {
  const parts = useMemo(() => tokens(code, lang), [code, lang]);
  return <>{parts.map(([kind, text], i): ReactNode => (kind ? <span key={i} className={`tok-${kind}`}>{text}</span> : text))}</>;
}

/** A block of code: its language, colours and a copy button. */
export default function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const [copied, setCopied] = useState(false);
  /** Colouring is deferred until the block nears the viewport; plain text shows first. */
  const [preRef, near] = useNearViewport<HTMLPreElement>('400px');
  const name = codeName(lang);
  const copy = () =>
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{name ?? 'Text'}</span>
        <button type="button" onClick={copy} aria-label="Copy code">
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre tabIndex={0} ref={preRef}>
        <code>{near ? <Highlight code={code} lang={lang} /> : code}</code>
      </pre>
    </div>
  );
}

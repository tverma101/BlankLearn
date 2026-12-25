import { useId, useMemo, useState } from 'react';
import { numberCites, type PreparedSource } from '../ai/citations';
import { CiteContext, openSource } from './Cites';
import Markdown from './Markdown';

/** A reply with its citations as numbered chips, and the sources they name in a row under it. */
export default function CitedReply({ text: raw, prepared, live }: { text: string; prepared: readonly PreparedSource[]; live: boolean }) {
  const id = useId();
  const [open, setOpen] = useState<number | null>(null);
  const { text, cites } = useMemo(() => numberCites(raw, prepared), [raw, prepared]);
  const context = useMemo(() => ({ id, cites, open, toggle: (n: number) => setOpen((now) => (now === n ? null : n)) }), [id, cites, open]);
  const sources = cites.filter((cite, i) => cite.source && cites.findIndex((other) => other.number === cite.number) === i);
  return (
    <CiteContext.Provider value={context}>
      <Markdown text={text} live={live} cited />
      {!live && (
        <div className="cite-sources" role="group" aria-label="Sources">
          {sources.map(({ source, quote, number }) => (
            <button key={number} type="button" aria-label={`Open ${source!.title}`} onClick={() => openSource(source!, quote)}>
              <b aria-hidden="true">{number}</b>
              <span>{source!.title}</span>
            </button>
          ))}
          {cites.some((cite) => !cite.source) && (
            <span className="cite-missing">
              <b aria-hidden="true">?</b>
              <span>Not found in your notes</span>
            </span>
          )}
        </div>
      )}
    </CiteContext.Provider>
  );
}

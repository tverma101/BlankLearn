import { createContext, useContext, type ReactNode } from 'react';
import { openCitation, plainCiteMarks, type CiteSource, type NumberedCite } from '../ai/citations';

type Cites = { id: string; cites: readonly NumberedCite[]; open: number | null; toggle: (n: number) => void };
/** The citations of the reply being drawn; CitedReply.tsx provides it. */
export const CiteContext = createContext<Cites | null>(null);

/** Which of these citations ("0 3") the learner has open here. */
const openIn = (context: Cites, cites?: string) => (context.open !== null && cites?.split(' ').includes(String(context.open)) ? context.open : null);

export function openSource(source: CiteSource, quote: string) {
  if (source.kind === 'note') openCitation(source.id, quote);
  else window.location.hash = `#/set/${source.id}`;
}

function Chip({ cites }: { cites?: string }) {
  const context = useContext(CiteContext);
  const n = Number(cites);
  const cite = context?.cites[n];
  if (!context || !cite) return null;
  const open = context.open === n;
  return (
    <button
      type="button"
      className={`cite-chip${cite.source ? '' : ' is-missing'}`}
      aria-label={cite.source ? `Source ${cite.number}: ${cite.source.title}` : 'Not found in your notes'}
      aria-expanded={open}
      aria-controls={open ? `${context.id}-quote` : undefined}
      onClick={() => context.toggle(n)}
    >
      {cite.number ?? '?'}
    </button>
  );
}

function Claim({ cites, children }: { cites?: string; children?: ReactNode }) {
  const context = useContext(CiteContext);
  return <span className={context && openIn(context, cites) !== null ? 'cite-claim' : undefined}>{children}</span>;
}

/** The words of the open citation, under the paragraph, list item or table it is in. */
function Quote({ cites }: { cites?: string }) {
  const context = useContext(CiteContext);
  const n = context && openIn(context, cites);
  const cite = context && n !== null ? context.cites[n] : undefined;
  if (!context || !cite) return null;
  const { source, quote } = cite;
  const words = plainCiteMarks(quote);
  return (
    <div id={`${context.id}-quote`} className="cite-quote" role="group" aria-label={source ? `From ${source.title}` : 'Not found in your notes'}>
      {!source && <p>This quote is not in your notes.</p>}
      {words && <p>“{words}”</p>}
      {source && (
        <button type="button" className="btn btn-primary btn-sm" onClick={() => openSource(source, quote)}>
          {source.kind === 'note' ? 'Open note' : 'Open set'}
        </button>
      )}
    </div>
  );
}

/** What Markdown draws for the elements citeMarkdown.ts puts in a reply. */
export const citeComponents = { 'cite-chip': Chip, 'cite-claim': Claim, 'cite-quote': Quote };

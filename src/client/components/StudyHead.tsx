import type { ReactNode } from 'react';
import { useSlidingBlock } from '../motion';
import '../styles/study.css';

type Props = {
  /** What is being studied; null while there is nothing yet. */
  name: string | null;
  due: number;
  onReview: () => void;
  /** A set's two halves: its modes and its cards. Notes, presentations and folders have no cards of their own to show. */
  tab?: 'modes' | 'cards';
  /** How many cards, once they are counted. */
  cards?: number | null;
  onModes?: () => void;
  onCards?: () => void;
  /** At the end of the tab row: what can be done here. */
  children?: ReactNode;
};

/** The top of the Study page, the same on both of its tabs: Study › the set, Review, then Modes and Cards. */
export default function StudyHead({ name, due, onReview, tab, cards, onModes, onCards, children }: Props) {
  const tabs = useSlidingBlock<HTMLElement>('study', tab);
  return (
    <>
      <div className="study-head">
        <div className="study-title">
          <h1 className="page-title" id="study-heading" tabIndex={-1}>
            Study
          </h1>
          {name !== null && (
            <>
              <span className="study-title-sep" aria-hidden="true">
                ›
              </span>
              <span className="sr-only">Studying</span>
              {tab === 'cards' ? (
                <h2 className="study-source-name" id="exercise-heading" title={name}>
                  {name}
                </h2>
              ) : (
                <strong className="study-source-name" title={name}>
                  {name}
                </strong>
              )}
            </>
          )}
        </div>
        {due > 0 && (
          // Spaced review across everything studied, hardest first: one button beside the title, not a banner.
          <button type="button" className="btn btn-primary study-due" onClick={onReview} title="Spaced review across everything you have studied, hardest first">
            Review {due} due
          </button>
        )}
      </div>
      {(tab || children) && (
        <div className={`study-bar${tab ? ' has-tabs' : ''}`}>
          {tab && (
            <nav ref={tabs} className="study-tabs" aria-label={name ?? 'Study'}>
              <button type="button" aria-current={tab === 'modes' ? 'page' : undefined} onClick={onModes}>
                Modes
              </button>
              <button type="button" aria-current={tab === 'cards' ? 'page' : undefined} onClick={onCards}>
                Cards{typeof cards === 'number' && <span> {cards}</span>}
              </button>
            </nav>
          )}
          {children}
        </div>
      )}
    </>
  );
}

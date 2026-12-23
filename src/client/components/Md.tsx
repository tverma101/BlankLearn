import { lazy, memo, Suspense } from 'react';
import { CLOZE_GAP } from '../../core/facts';
import Gap, { GAP_TAIL } from './Gap';

const MdBody = lazy(() => import('./MdBody'));

/** The same markup while the Markdown renderer loads, so nothing shifts. */
function Plain({ children }: { children: string }) {
  const parts = children.split(CLOZE_GAP);
  return (
    <span className="md">
      {parts.map((part, i) => {
        const tail = i > 0 ? (GAP_TAIL.exec(part)?.[0] ?? '') : '';
        return (
          <span key={i}>
            {i > 0 && <Gap tail={tail} />}
            {part.slice(tail.length)}
          </span>
        );
      })}
    </span>
  );
}

/**
 * Inline Markdown for card text: emphasis and math, with the cloze gap drawn as a blank.
 * Memoised on the text: parents that re-render often (game timers, ticking
 * clocks) must not re-parse the same card text every frame.
 */
export default memo(function Md({ children }: { children: string }) {
  return (
    <Suspense fallback={<Plain>{children}</Plain>}>
      <MdBody>{children}</MdBody>
    </Suspense>
  );
});

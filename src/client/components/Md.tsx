import { lazy, memo, Suspense } from 'react';
import { CLOZE_GAP } from '../../core/facts';

const MdBody = lazy(() => import('./MdBody'));

/** The same markup while the Markdown renderer loads, so nothing shifts. */
function Plain({ children }: { children: string }) {
  const parts = children.split(CLOZE_GAP);
  return (
    <span className="md">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span className="gap" role="img" aria-label="blank" />}
          {part}
        </span>
      ))}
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

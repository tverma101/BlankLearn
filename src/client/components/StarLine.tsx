import { useEffect, useState } from 'react';
import { REPO_URL, markStarAskDone, markStarAskSeen, starAskDue } from '../starAsk';

/** One quiet line at the foot of Home. It never moves, covers or interrupts anything. */
export default function StarLine({ day }: { day: number }) {
  const [open, setOpen] = useState(() => starAskDue(day));
  useEffect(() => {
    if (open) markStarAskSeen(day);
  }, [open, day]);
  if (!open) return null;
  const close = () => {
    markStarAskDone();
    setOpen(false);
  };
  return (
    <p className="home-star">
      <a href={REPO_URL} target="_blank" rel="noreferrer noopener" onClick={close}>
        <span aria-hidden="true">☆</span> Star BlankLearn on GitHub
      </a>
      <button type="button" onClick={close} aria-label="Hide the GitHub star link for good">
        ×
      </button>
    </p>
  );
}

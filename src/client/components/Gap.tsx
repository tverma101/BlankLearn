/** The marks that close up to the word before them. */
export const GAP_TAIL = /^[,.;:!?)\]}'"’”…%]+/;

/** A blank in a card's prompt. The punctuation after it stays on its line, as it would after a word. */
export default function Gap({ tail = '' }: { tail?: string }) {
  const blank = <span className="gap" role="img" aria-label="blank" />;
  return tail ? (
    <span className="gap-word">
      {blank}
      {tail}
    </span>
  ) : (
    blank
  );
}

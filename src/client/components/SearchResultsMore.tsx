/** Keep typing responsive without hiding matches from the learner. */
export const SEARCH_RESULT_BATCH = 50;

type Props = { shown: number; total: number; onMore: () => void };

export default function SearchResultsMore({ shown, total, onMore }: Props) {
  if (shown >= total) return null;
  return (
    <p className="meta">
      Showing {shown} of {total} matches.{' '}
      <button
        type="button"
        className="btn btn-link"
        onClick={(event) => {
          const results = event.currentTarget.closest('section');
          onMore();
          // The new rows precede the button in tab order. Start at the first
          // new result, including when the final batch removes the button.
          requestAnimationFrame(() => {
            results?.querySelectorAll('.lib-folder-li, .item-row')[shown]
              ?.querySelector<HTMLElement>('.lib-folder-name, .item-lead')?.focus();
          });
        }}
      >
        Show {Math.min(SEARCH_RESULT_BATCH, total - shown)} more
      </button>
    </p>
  );
}

/** The BlankLearn mark: lines of notes with one blank. Decorative; its button or heading carries the name. */
export default function Logo() {
  return (
    <svg className="wordmark-logo" viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" focusable="false">
      <rect width="32" height="32" fill="#546bf3" />
      <g fill="none" stroke="#fff" strokeLinecap="round">
        <path d="M8.5 10h15M8.5 22h10M8.5 16h2.5" strokeWidth="2.6" />
        <rect x="14.5" y="13" width="9" height="6" rx="1.5" strokeWidth="1.8" />
      </g>
    </svg>
  );
}

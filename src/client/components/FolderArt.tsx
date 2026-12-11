/** A drawn folder in its own colour; pages stick out when something is in it. Decorative: the name beside it says which. */
export default function FolderArt({ items }: { items: number }) {
  return (
    <svg className="folder-art" viewBox="0 0 96 70" aria-hidden="true" focusable="false">
      <path className="folder-back" d="M5 8h29l8 9h49v49H5z" />
      {items > 1 && (
        <g className="folder-page folder-page-b">
          <rect x="22" y="9" width="58" height="46" />
          <path d="M30 18h32M30 25h24" />
        </g>
      )}
      {items > 0 && (
        <g className="folder-page folder-page-a">
          <rect x="15" y="14" width="58" height="46" />
          <path d="M23 22h34M23 28h22" />
        </g>
      )}
      <path className="folder-front" d="M1 32h94l-6 37H7z" />
      <path className="folder-edge" d="M1 32h94" />
    </svg>
  );
}

/** "Empty", "1 item", "4 items". */
export const itemsText = (n: number): string => (n === 0 ? 'Empty' : `${n} item${n === 1 ? '' : 's'}`);

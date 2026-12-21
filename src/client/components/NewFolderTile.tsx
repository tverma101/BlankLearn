import { useRef, useState } from 'react';
import NavIcon from './NavIcon';

/** The dashed tile after the folders: press it, name the folder, Enter makes it. */
export default function NewFolderTile({ onCreate }: { onCreate: (name: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const cancel = () => {
    setName(null);
    requestAnimationFrame(() => button.current?.focus());
  };
  if (name === null)
    return (
      <button ref={button} type="button" className="home-folder is-new" onClick={() => setName('')}>
        <NavIcon name="new" />
        <span className="home-folder-name">New folder</span>
      </button>
    );
  return (
    <form
      className="home-folder is-new"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) onCreate(name.trim());
      }}
    >
      <input
        className="home-folder-input"
        aria-label="Folder name"
        placeholder="Folder name"
        maxLength={60}
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => event.key === 'Escape' && cancel()}
        onBlur={() => !name.trim() && setName(null)}
      />
      <button type="submit" className="home-folder-add" disabled={!name.trim()}>
        Add
      </button>
    </form>
  );
}

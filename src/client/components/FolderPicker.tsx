/**
 * A compact folder choice: "No folder", every folder, or a new one made on
 * the spot. Enter creates the new folder, Escape backs out; nothing here is
 * a form, so it never submits the screen it sits on.
 */
import { useId, useRef, useState } from 'react';
import { canNestFolder, createFolder, folderOptions, folderStore } from '../folders';
import '../styles/library.css';

const NEW = '__new_folder__';
const UNCHOSEN = '__choose__';
/** Run after this render, so focus lands on the field that just appeared. */
const afterFrame = (run: () => void) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
};

export default function FolderPicker({
  value,
  onChange,
  label,
  id,
  placeholder
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
  id?: string;
  /** Start unchosen, so picking "No folder" still fires when value is already null. */
  placeholder?: string;
}) {
  const folders = folderStore.useAll();
  const auto = useId();
  const selectId = id ?? auto;
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState(false);
  const showPlaceholder = placeholder !== undefined && !picked && !adding;
  const [name, setName] = useState('');
  const [duplicateName, setDuplicateName] = useState<string | null>(null);
  const errorId = `${selectId}-name-error`;
  const nameRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  // A folder that no longer exists reads as no folder.
  const current = value && folders.some((f) => f.id === value) ? value : null;
  const save = () => {
    const clean = name.trim();
    if (!clean) return;
    // A new folder goes inside the folder currently picked, when there is one.
    const existing = folderStore.all();
    const folder = createFolder(clean, current);
    if (!folder) return;
    if (existing.some((item) => item.id === folder.id)) {
      setDuplicateName(folder.name);
      nameRef.current?.focus();
      return;
    }
    setAdding(false);
    setName('');
    onChange(folder.id);
    // The field the focus was in is about to unmount; return it to the list.
    afterFrame(() => selectRef.current?.focus());
  };
  const cancel = () => {
    setAdding(false);
    setName('');
    setDuplicateName(null);
    afterFrame(() => selectRef.current?.focus());
  };

  return (
    <span className="folder-picker">
      {label && (
        <label className="folder-picker-label" htmlFor={selectId}>
          {label}
        </label>
      )}
      <select
        ref={selectRef}
        id={selectId}
        className="text-input folder-picker-select"
        aria-label={label ? undefined : 'Folder'}
        value={adding ? NEW : showPlaceholder ? UNCHOSEN : (current ?? '')}
        onChange={(event) => {
          setPicked(true);
          if (event.target.value === NEW) {
            setAdding(true);
            setName('');
            setDuplicateName(null);
            afterFrame(() => nameRef.current?.focus());
          } else {
            setAdding(false);
            setName('');
            setDuplicateName(null);
            onChange(event.target.value || null);
          }
        }}
      >
        {showPlaceholder && (
          <option value={UNCHOSEN} disabled>
            {placeholder}
          </option>
        )}
        <option value="">No folder</option>
        {folderOptions(folders).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
        {/* Folders nest two levels deep: inside a level-2 folder there is nowhere to put a new one. */}
        {canNestFolder(current) && <option value={NEW}>New folder…</option>}
      </select>
      {adding && (
        <span className="folder-picker-new">
          <input
            ref={nameRef}
            className="text-input folder-picker-name"
            aria-label="New folder name"
            aria-invalid={duplicateName ? true : undefined}
            aria-describedby={duplicateName ? errorId : undefined}
            value={name}
            placeholder="Folder name"
            maxLength={60}
            onChange={(event) => {
              setName(event.target.value);
              setDuplicateName(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
              }
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={!name.trim()} onClick={save}>
            Create folder
          </button>
          <button type="button" className="btn btn-link" onClick={cancel}>
            Cancel
          </button>
          {duplicateName && (
            <span id={errorId} className="field-error" role="alert">
              There is already a folder called {duplicateName} here.
            </span>
          )}
        </span>
      )}
    </span>
  );
}

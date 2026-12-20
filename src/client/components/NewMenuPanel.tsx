import { useEffect, useState, type RefObject } from 'react';
import type { NewMenuActions } from './NewMenu';
import NavIcon, { type IconName } from './NavIcon';

type Props = NewMenuActions & {
  at: { top: number; left: number };
  id: string;
  panel: RefObject<HTMLDivElement | null>;
  close: (refocus?: boolean) => void;
};

export default function NewMenuPanel({ at, id, panel, close, onSources, onNote, onSet, onFolder, onPresentation, onQuiz }: Props) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');

  const choose = (run: () => void) => {
    close(false);
    run();
  };

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('input, [role="menuitem"]')?.focus();
  }, [naming, panel]);

  const items: Array<{ icon: IconName; label: string; hint: string; run: () => void }> = [
    ...(onSources ? [{ icon: 'download' as IconName, label: 'Add sources', hint: 'PDFs, slides, photos or a folder', run: () => choose(onSources) }] : []),
    { icon: 'note', label: 'Note', hint: 'Write something down', run: () => choose(onNote) },
    { icon: 'flashcards', label: 'Study set', hint: 'Flashcards and practice', run: () => choose(onSet) },
    ...(onPresentation ? [{ icon: 'slides' as IconName, label: 'Presentation', hint: 'Slides you can edit', run: () => choose(onPresentation) }] : []),
    ...(onQuiz ? [{ icon: 'test' as IconName, label: 'Quiz', hint: 'Multiple-choice questions', run: () => choose(onQuiz) }] : []),
    { icon: 'folder', label: 'Folder', hint: 'For a class or a unit', run: () => setNaming(true) }
  ];

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      // While naming a folder, Tab moves between the name field and Create;
      // it must not close the dialog and throw the typed name away (#376).
      if (!naming) return close(false);
      const fields = [...(panel.current?.querySelectorAll<HTMLElement>('input, button') ?? [])].filter(
        (field) => !(field as HTMLButtonElement).disabled
      );
      if (fields.length === 0) return;
      const first = fields[0]!;
      const last = fields[fields.length - 1]!;
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (naming || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const list = [...(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const now = list.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (now + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  };

  return (
    <div ref={panel} id={id} className="new-menu" style={at} role={naming ? 'dialog' : 'menu'} aria-label={naming ? 'New folder' : 'New'} onKeyDown={onKeyDown}>
      {naming ? (
        <form
          className="new-folder"
          onSubmit={(event) => {
            event.preventDefault();
            const clean = name.trim();
            if (clean) choose(() => onFolder(clean));
          }}
        >
          <input className="text-input" aria-label="Folder name" placeholder="Folder name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            Create
          </button>
        </form>
      ) : (
        items.map((item) => (
          <button key={item.label} type="button" role="menuitem" tabIndex={-1} className="new-item" onClick={item.run}>
            <NavIcon name={item.icon} />
            <span>
              <span className="new-item-label">{item.label}</span>
              <span className="new-item-hint">{item.hint}</span>
            </span>
          </button>
        ))
      )}
    </div>
  );
}

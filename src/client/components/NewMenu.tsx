import { useEffect, useId, useRef, useState } from 'react';
import NavIcon, { type IconName } from './NavIcon';

type Props = {
  onNote: () => void;
  onSet: () => void;
  onFolder: (name: string) => void;
  /** Start a blank presentation; absent where the screen does not offer it. */
  onPresentation?: () => void;
  /** Start a quiz by hand; absent where the screen does not offer it. */
  onQuiz?: () => void;
};

/** The sidebar's "New" button: everything the learner can start, none of it assumed. */
export default function NewMenu({ onNote, onSet, onFolder, onPresentation, onQuiz }: Props) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = at !== null;

  const close = (refocus = true) => {
    setAt(null);
    setNaming(false);
    setName('');
    if (refocus) button.current?.focus();
  };
  const toggle = () => {
    if (open) return close();
    // Fixed, because the sidebar scrolls and would clip it.
    const box = button.current?.getBoundingClientRect();
    setAt({ top: (box?.bottom ?? 0) + 4, left: Math.max(8, box?.left ?? 8) });
  };
  const choose = (run: () => void) => {
    close(false);
    run();
  };

  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('input, [role="menuitem"]')?.focus();
  }, [open, naming]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const items: Array<{ icon: IconName; label: string; hint: string; run: () => void }> = [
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
    <>
      <button ref={button} type="button" className="new-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label="New" data-tip="New" onClick={toggle}>
        <NavIcon name="new" />
        <span className="nav-label">New</span>
      </button>
      {at && (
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
      )}
    </>
  );
}

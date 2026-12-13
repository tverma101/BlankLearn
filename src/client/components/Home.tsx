import { useEffect, useRef, useState, type ReactNode } from 'react';
import { childFolders, folderStore } from '../folders';
import { noteStore, noteTitle } from '../notes';
import { quizStore } from '../quizzes';
import { deckStore } from '../decks';
import type { RecentQuiz } from '../recent';
import type { IconName } from './NavIcon';
import NavIcon from './NavIcon';
import FolderArt, { itemsText } from './FolderArt';
import FolderPicker from './FolderPicker';

const ROWS = 6;
const NOTES_FILE_ACCEPT =
  '.md,.markdown,.txt,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

type Props = {
  sets: readonly RecentQuiz[];
  openSetId: string | null;
  /** Ids Clear history hid from Recent. */
  hidden: readonly string[];
  draft: string;
  onDraft: (text: string) => void;
  busy: boolean;
  modKey: string;
  touch: boolean;
  /** Due cards, streak and today's goal. */
  status: ReactNode;
  welcome: ReactNode;
  onFile: (file: File | undefined) => void;
  onMakeSet: (folderId: string | null) => void;
  onSaveNote: (folderId: string | null) => void;
  onNewNote: () => void;
  onMakeWithAi: () => void;
  onAsk: () => void;
  onImport: () => void;
  onOpenSet: (id: string) => void;
  onOpenNote: (id: string) => void;
  onOpenQuiz: (id: string) => void;
  onOpenDeck: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onLibrary: () => void;
  onClearRecent: (ids: string[]) => void;
  onSample: () => void;
};

/** "Today"/"Yesterday" by calendar day: a fixed 24h step mislabels the hour after a DST change. */
export function when(at: number, now = Date.now()): string {
  const startOfDay = (time: number) => {
    const date = new Date(time);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  };
  const today = startOfDay(now);
  if (startOfDay(at) === today) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (startOfDay(at) === yesterday.getTime()) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** The first screen: a box for anything, the things you can start, and what you were doing. */
export default function Home(props: Props) {
  const { sets, draft, hidden } = props;
  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();
  const [folderId, setFolderId] = useState<string | null>(null);
  /** A second Create set click while the first create is still generating is ignored, not queued. */
  const makingRef = useRef(false);
  useEffect(() => {
    if (!props.busy) makingRef.current = false;
  }, [props.busy]);
  const makeSet = () => {
    if (makingRef.current || props.busy) return;
    makingRef.current = true;
    try {
      props.onMakeSet(folderId);
    } catch (error) {
      makingRef.current = false;
      throw error;
    }
  };
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const started = sets.length + notes.length + quizzes.length + decks.length + folders.length > 0;
  const n = words(draft);
  const itemsIn = (id: string) => [...sets, ...notes, ...quizzes, ...decks].filter((item) => item.folderId === id).length + childFolders(folders, id).length;

  const all = [
    ...sets.map((s) => ({
      id: s.id,
      icon: 'flashcards' as IconName,
      title: s.title,
      at: s.updatedAt,
      meta: 'Study set',
      badge: s.score && s.score.total > 0 ? Math.round((s.score.correct / s.score.total) * 100) : null,
      open: () => props.onOpenSet(s.id)
    })),
    ...notes.map((note) => ({ id: note.id, icon: 'note' as IconName, title: noteTitle(note), at: note.updatedAt, meta: 'Note', badge: null, open: () => props.onOpenNote(note.id) })),
    ...quizzes.map((q) => ({
      id: q.id,
      icon: 'test' as IconName,
      title: q.title,
      at: q.updatedAt,
      meta: `Quiz, ${q.questions.length} ${q.questions.length === 1 ? 'question' : 'questions'}`,
      badge: q.last ? Math.round((q.last.correct / q.last.total) * 100) : null,
      open: () => props.onOpenQuiz(q.id)
    })),
    ...decks.map((d) => ({
      id: d.id,
      icon: 'slides' as IconName,
      title: d.title,
      at: d.updatedAt,
      meta: `Presentation, ${d.slides.length} ${d.slides.length === 1 ? 'slide' : 'slides'}`,
      badge: null,
      open: () => props.onOpenDeck(d.id)
    }))
  ].sort((a, b) => b.at - a.at);
  const recent = all.filter((item) => !hidden.includes(item.id));

  const starts: Array<{ icon: IconName; color: string; label: string; hint: string; run: () => void }> = [
    { icon: 'note', color: 'c-cobalt', label: 'New note', hint: 'Write it down, keep it', run: props.onNewNote },
    { icon: 'create', color: 'c-violet', label: 'Make with AI', hint: 'Notes, cards and a quiz', run: props.onMakeWithAi },
    { icon: 'ask', color: 'c-mint', label: 'Ask AI', hint: 'Chat about anything', run: props.onAsk },
    { icon: 'library', color: 'c-amber', label: 'Import cards', hint: 'Quizlet, Anki or a sheet', run: props.onImport }
  ];

  return (
    <div className="home">
      <h2 id="empty-heading" className="page-title">
        {started ? 'Home' : 'What are you studying?'}
      </h2>
      {!started && <p className="hero-sub">Keep notes, make flashcards and quizzes, sort it all into folders.</p>}
      {props.welcome}
      {props.status}

      <section
        className={`dropzone home-box${dragging ? ' is-dragging' : ''}`}
        aria-label="Add notes"
        onDragOver={(event) => {
          if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          const dropped = event.dataTransfer?.files?.[0];
          if (!dropped) return;
          event.preventDefault();
          setDragging(false);
          props.onFile(dropped);
        }}
      >
        <label className="sr-only" htmlFor="feedback-input">
          Your notes
        </label>
        <textarea
          id="feedback-input"
          className="home-input"
          dir="auto"
          value={draft}
          onChange={(event) => props.onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !draft.trim()) return;
            event.preventDefault();
            makeSet();
          }}
          placeholder={props.touch ? 'Write or paste notes…' : 'Write or paste notes, or drop a file…'}
          rows={draft ? 8 : 4}
          aria-describedby="feedback-hint"
          spellCheck={false}
        />
        <div className="home-foot">
          {draft.trim() ? (
            <>
              <button type="button" className="btn btn-primary" onClick={makeSet} disabled={props.busy}>
                Create set
              </button>
              <button type="button" className="btn btn-outline" onClick={() => props.onSaveNote(folderId)}>
                Save as note
              </button>
              <FolderPicker value={folderId} onChange={setFolderId} label="Folder" />
              <button type="button" className="btn btn-link" onClick={() => props.onDraft('')}>
                Clear
              </button>
              <span id="feedback-hint" className="meta home-count">
                {n} {n === 1 ? 'word' : 'words'}
                <span className="kbd-hint">
                  {' '}
                  · <kbd>{props.modKey}</kbd>
                  <kbd>Enter</kbd> makes a set
                </span>
              </span>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-link is-strong" onClick={() => file.current?.click()}>
                Choose file
              </button>
              <span id="feedback-hint" className="meta home-count">
                .md, .txt, .pdf or .docx
              </span>
            </>
          )}
        </div>
        <input
          ref={file}
          type="file"
          className="sr-only"
          tabIndex={-1}
          accept={NOTES_FILE_ACCEPT}
          aria-label="Notes file"
          onChange={(event) => {
            props.onFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </section>

      <div className="home-starts">
        {starts.map((s) => (
          <button key={s.label} type="button" className={`home-start ${s.color}`} onClick={s.run}>
            <NavIcon name={s.icon} />
            <span className="home-start-label">{s.label}</span>
            <span className="home-start-hint">{s.hint}</span>
          </button>
        ))}
      </div>

      {folders.length > 0 && (
        <section className="pickup" aria-labelledby="home-folders">
          <h2 id="home-folders" className="pickup-head">
            Folders
          </h2>
          <ul className="lib-folders">
            {childFolders(folders, null).map((f) => {
              const inside = itemsIn(f.id);
              return (
                <li key={f.id} className="lib-folder-li">
                  <div className={`lib-folder c-${f.color}`}>
                    <FolderArt items={inside} />
                    <span className="lib-folder-text">
                      <button type="button" className="lib-folder-name" onClick={() => props.onOpenFolder(f.id)}>
                        {f.name}
                      </button>
                      <span className="meta lib-folder-count">{itemsText(inside)}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {recent.length > 0 && (
        <section className="pickup" aria-labelledby="pickup-heading">
          <div className="pickup-headrow">
            <h2 id="pickup-heading" className="pickup-head">
              Recent
            </h2>
            <button type="button" className="btn btn-link pickup-clear" onClick={() => props.onClearRecent(all.map((item) => item.id))}>
              Clear history
            </button>
          </div>
          <ul className="lead-list home-recent">
            {recent.slice(0, ROWS).map((item) => (
              <li key={item.id}>
                <button type="button" className="lead" onClick={item.open}>
                  <NavIcon name={item.icon} />
                  <span className="lead-title">{item.title}</span>
                  <span className="lead-dots" aria-hidden="true" />
                  <span className="lead-meta">
                    {item.meta} · {when(item.at)}
                  </span>
                  {item.badge !== null && <span className={`lead-badge ${item.badge >= 80 ? 'is-ok' : 'is-mid'}`}>{item.badge}%</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {all.length > Math.min(recent.length, ROWS) && (
        <button type="button" className="btn btn-link pickup-more" onClick={props.onLibrary}>
          Everything in your library
        </button>
      )}

      {!started && (
        <div className="cta-bar">
          <p className="cta-text">
            New here? Try the sample <span className="cta-detail">(biology)</span>
          </p>
          <button type="button" className="btn cta-btn" onClick={props.onSample}>
            Start sample
          </button>
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { version } from '../../../package.json';
import {
  backupContents,
  buildFullBackup,
  deleteAllData,
  droppedEntryLabels,
  formatBytes,
  isPersisted,
  parseFullBackup,
  requestPersistence,
  restoreFullBackup,
  usedBytes
} from '../backup';
import { forgetAllKeys } from '../ai/keyStore';
import { clientStorageKind, flushClientStorage } from '../clientStorage';
import { unsavedEntries } from '../saveHealth';
import { downloadTextFile } from '../exportAnki';
import { routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type SettingsSection } from '../route';
import { BREAK_MAX_MINUTES, DEFAULT_FOCUS_TIMER, FOCUS_MAX_MINUTES, type Appearance, type NavStyle, type Settings as SettingsValue } from '../settings';
import AiConnections from './AiConnections';
import MemorySettings from './MemorySettings';
import PrivacyNote from './PrivacyNote';

const minuteOptions = (max: number) => Array.from({ length: max }, (_, index) => (
  <option key={index + 1} value={index + 1}>{index + 1} min</option>
));
const FOCUS_DURATIONS = minuteOptions(FOCUS_MAX_MINUTES);
const BREAK_DURATIONS = minuteOptions(BREAK_MAX_MINUTES);

const SECTIONS = SETTINGS_SECTIONS.map((id) => ({ id, label: SETTINGS_LABELS[id] }));

const SOURCE_URL = 'https://github.com/tverma101/BlankLearn';

// A confirmed restore or full wipe can wait on storage after Settings unmounts.
// Retain the lock for this tab so reopening Settings cannot start a competing
// destructive operation while the first one is still working.
let dataOperation = false;
const dataOperationListeners = new Set<() => void>();
const subscribeDataOperation = (listener: () => void) => {
  dataOperationListeners.add(listener);
  return () => { dataOperationListeners.delete(listener); };
};
const dataOperationSnapshot = () => dataOperation;
function setDataOperation(busy: boolean) {
  dataOperation = busy;
  dataOperationListeners.forEach((listener) => listener());
}

/** One setting: name and a one-line hint on the left, the control on the right. */
function Row({ label, hint, hintId, htmlFor, danger, children }: { label: string; hint?: ReactNode; hintId?: string; htmlFor?: string; danger?: boolean; children: ReactNode }) {
  return (
    <div className={`settings-row${danger ? ' is-danger' : ''}`}>
      <div className="settings-text">
        {htmlFor ? (
          <label className="settings-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="settings-label">{label}</span>
        )}
        {hint && <p className="settings-hint" id={hintId}>{hint}</p>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

/** A small set of radio buttons that reads as one switch. */
function Choice<T extends string>({ name, label, value, options, onChange }: { name: string; label: string; value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="seg-group" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.id} className={`seg-item${value === o.id ? ' is-on' : ''}`}>
          <input type="radio" name={name} className="sr-only" checked={value === o.id} onChange={() => onChange(o.id)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

type Props = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  settings: SettingsValue;
  onChange: (settings: SettingsValue) => void;
  setCount: number;
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  /** Storage was replaced or wiped: reload everything from it. */
  onDataReplaced: () => void;
  /** Delete every saved set and its study progress, keeping settings and chats. */
  onDeleteAllSets: () => void;
};

/** Preferences, this browser's saved data, AI connections and how privacy works, one section at a time. */
export default function Settings({ section, onSection, settings, onChange, setCount, appearance, onAppearance, onDataReplaced, onDeleteAllSets }: Props) {
  const focusTimer = settings.focusTimer ?? DEFAULT_FOCUS_TIMER;
  const dataBusy = useSyncExternalStore(subscribeDataOperation, dataOperationSnapshot);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<'restore' | 'delete' | 'delete-sets' | null>(null);
  const [typedDelete, setTypedDelete] = useState('');
  const deleteSetsButton = useRef<HTMLButtonElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const deleteAllButton = useRef<HTMLButtonElement>(null);
  /** Cancel whichever confirm is open, and put focus back on the button that opened it. */
  const cancelConfirm = () => {
    const which = confirm;
    setConfirm(null);
    if (which === 'restore') restoreButton.current?.focus();
    else if (which === 'delete-sets') deleteSetsButton.current?.focus();
    else if (which === 'delete') deleteAllButton.current?.focus();
  };
  const onConfirmKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelConfirm();
      return;
    }
    // Keep Tab inside the confirm: an alertdialog whose focus can tab out
    // to the page behind it (and then ignore Escape) strands the learner.
    if (event.key !== 'Tab') return;
    const focusables = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    }
  };
  const statusRef = useRef<HTMLParagraphElement>(null);
  /** Set when an action removed the control that had focus; the status line takes it. */
  const focusStatus = useRef(false);
  useEffect(() => {
    if (!focusStatus.current || !status) return;
    focusStatus.current = false;
    statusRef.current?.focus();
  }, [status]);
  const [pending, setPending] = useState<ReturnType<typeof parseFullBackup>>(null);
  /** The learner has seen which backup parts a restore will leave out. */
  const [restoreAck, setRestoreAck] = useState(false);
  const pendingContents = pending ? backupContents(pending) : '';
  const needsRestoreAck = !pendingContents || Boolean(pending?.dropped.length || pending?.partial?.length);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [goalText, setGoalText] = useState(String(settings.dailyGoal));
  const goalRef = useRef<HTMLInputElement>(null);
  const previousGoal = useRef(settings.dailyGoal);
  // Focus alone isn't an edit. Follow a new saved goal unless the focused
  // field actually differs from its previous saved value.
  useEffect(() => {
    const previous = String(previousGoal.current);
    previousGoal.current = settings.dailyGoal;
    setGoalText((text) =>
      document.activeElement !== goalRef.current || text === previous ? String(settings.dailyGoal) : text
    );
  }, [settings.dailyGoal]);
  const fileInput = useRef<HTMLInputElement>(null);
  const backupSelection = useRef(0);
  const bytes = usedBytes();

  useEffect(() => {
    void isPersisted().then(setPersisted);
  }, []);

  const exportBackup = () => {
    const day = new Date().toISOString().slice(0, 10);
    const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup(new Date(), undefined, unsavedEntries()));
    setStatus(ok ? { ok: true, text: 'Backup downloaded.' } : { ok: false, text: 'The browser blocked the download.' });
  };

  const pickBackup = async (file: File | undefined) => {
    if (!file || dataOperation) return;
    // A different file supersedes the previous destructive confirmation immediately,
    // even while the browser is still reading the new file.
    const selection = ++backupSelection.current;
    setPending(null);
    setConfirm(null);
    setRestoreAck(false);
    setStatus(null);
    let backup: ReturnType<typeof parseFullBackup>;
    try {
      // A full library can legitimately be tens of megabytes (#275); the entry
      // caps in parseFullBackup remain the real per-key guard.
      backup = file.size > 150 * 1024 * 1024 ? null : parseFullBackup(await file.text());
    } catch {
      if (selection === backupSelection.current) setStatus({ ok: false, text: `Couldn’t read ${file.name}. Choose the backup again.` });
      return;
    }
    if (selection !== backupSelection.current || dataOperation) return;
    if (!backup) {
      setStatus({ ok: false, text: `${file.name} isn't a BlankLearn backup. (A single set's backup goes in Study → Sets and quizzes → Import cards.)` });
      return;
    }
    setPending(backup);
    setRestoreAck(false);
    setConfirm('restore');
    setStatus(null);
  };

  const goalForm = (
    <form
      className="settings-inline"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const goal = Number(goalText);
        if (!goalText.trim() || !Number.isInteger(goal) || goal < 0 || goal > 500) {
          // Say why nothing saved, instead of silently snapping the field back.
          // (noValidate above: the input's min/max would otherwise block the
          // submit and swallow this message in some browsers, never show in others.)
          setGoalText(String(settings.dailyGoal));
          focusStatus.current = true;
          setStatus({ ok: false, text: 'Enter a whole number from 0 to 500.' });
          return;
        }
        onChange({ ...settings, dailyGoal: goal });
        // Saving disables the Save button (nothing left to save); if it held
        // focus, the status line takes it instead of dropping focus to the body.
        focusStatus.current = true;
        setStatus({ ok: true, text: goal === 0 ? 'Daily goal turned off.' : `Daily goal set to ${goal} answers.` });
      }}
    >
      <input
        ref={goalRef}
        id="daily-goal"
        aria-describedby="daily-goal-hint"
        className="text-input settings-num"
        type="number"
        min={0}
        max={500}
        value={goalText}
        onChange={(event) => {
          setGoalText(event.target.value);
          setStatus(null);
        }}
      />
      <button type="submit" className="btn btn-link" disabled={goalText === String(settings.dailyGoal)}>
        Save
      </button>
    </form>
  );

  const statusLine = status && (
    <p ref={statusRef} tabIndex={-1} className={status.ok ? 'meta export-status' : 'field-error'} role="status">
      {status.text}
    </p>
  );

  return (
    <section className="settings" aria-labelledby="settings-heading">
      <h2 id="settings-heading" className="page-title">
        Settings
      </h2>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={routeHash({ view: 'settings', section: s.id })}
              className={`settings-nav-item${section === s.id ? ' is-active' : ''}`}
              aria-current={section === s.id ? 'page' : undefined}
              onClick={(event) => {
                event.preventDefault();
                setStatus(null);
                onSection(s.id);
              }}
            >
              {s.label}
            </a>
          ))}
        </nav>

        <div className="settings-body">
          {section === 'general' && (
            <section aria-label="General">
              <Row label="Theme" hint="System follows your device's dark or light setting.">
                <Choice<Appearance>
                  name="theme"
                  label="Theme"
                  value={appearance}
                  options={[
                    { id: 'system', label: 'System' },
                    { id: 'dark', label: 'Dark' },
                    { id: 'light', label: 'Light' }
                  ]}
                  onChange={onAppearance}
                />
              </Row>
              <Row label="Sidebar" hint="Auto shows icons only on screens narrower than 1100px.">
                <Choice<NavStyle>
                  name="nav"
                  label="Sidebar"
                  value={settings.nav}
                  options={[
                    { id: 'auto', label: 'Auto' },
                    { id: 'labels', label: 'Labels' },
                    { id: 'icons', label: 'Icons' }
                  ]}
                  onChange={(nav) => onChange({ ...settings, nav })}
                />
              </Row>
            </section>
          )}

          {section === 'study' && (
            <section aria-label="Study">
              <Row label="Daily goal" hint="Checked answers per day. Enter 0 to turn the goal off." hintId="daily-goal-hint" htmlFor="daily-goal">
                {goalForm}
              </Row>
              <Row label="Show focus timer" htmlFor="show-focus-timer" hint="Show the timer in the sidebar, or under More on a phone. Hiding it does not stop a running countdown.">
                <input id="show-focus-timer" type="checkbox" checked={focusTimer.visible} onChange={(event) => onChange({ ...settings, focusTimer: { ...focusTimer, visible: event.target.checked } })} />
              </Row>
              <Row label="Focus duration" htmlFor="focus-duration" hint="Applies the next time you start a focus session.">
                <select id="focus-duration" className="model-picker" value={focusTimer.focusMinutes} onChange={(event) => onChange({ ...settings, focusTimer: { ...focusTimer, focusMinutes: Number(event.target.value) } })}>
                  {FOCUS_DURATIONS}
                </select>
              </Row>
              <Row label="Break duration" htmlFor="break-duration" hint="Applies the next time you start a break.">
                <select id="break-duration" className="model-picker" value={focusTimer.breakMinutes} onChange={(event) => onChange({ ...settings, focusTimer: { ...focusTimer, breakMinutes: Number(event.target.value) } })}>
                  {BREAK_DURATIONS}
                </select>
              </Row>
              {statusLine}
            </section>
          )}

          {section === 'data' && (
            <section aria-label="Your data">
              <Row
                label="Storage"
                hint={
                  <PrivacyNote kind="data" onDetails={() => onSection('about')} />
                }
              >
                <span className="meta settings-usage">
                  {setCount} {setCount === 1 ? 'set' : 'sets'} · {formatBytes(bytes)} in{' '}
                  {clientStorageKind() === 'indexeddb' ? 'IndexedDB' : 'this browser’s small store (about 5 MB), because it can’t use the larger one'}
                </span>
              </Row>
              <Row
                label="Keep my data"
                hint={persisted ? 'The browser won’t clear it when space runs low.' : 'Ask the browser not to clear it when space runs low.'}
              >
                {persisted === true ? (
                  <span className="meta">Protected</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-link"
                    disabled={persisted === null}
                    onClick={() =>
                      void requestPersistence().then((ok) => {
                        setPersisted(ok);
                        setStatus(
                          ok
                            ? { ok: true, text: 'The browser will keep your data when space runs low.' }
                            : { ok: false, text: "The browser didn't agree. Bookmarking the site or installing it can help; keep a backup either way." }
                        );
                      })
                    }
                  >
                    Protect from clean-up
                  </button>
                )}
              </Row>
              <Row label="Backup" hint="Every note, set, quiz, folder and setting in one file. AI keys are never included.">
                <button
                  type="button"
                  className="btn btn-link is-strong"
                  onClick={exportBackup}
                >
                  Download backup
                </button>
                <button ref={restoreButton} type="button" className="btn btn-link" disabled={dataBusy} onClick={() => fileInput.current?.click()}>
                  Restore backup
                </button>
              </Row>
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                className="sr-only"
                tabIndex={-1}
                aria-label="Backup file"
                disabled={dataBusy}
                onChange={(event) => {
                  void pickBackup(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              {confirm === 'restore' && pending && (
                <div className="stale-note" role="alertdialog" aria-label="Restore backup" onKeyDown={onConfirmKey}>
                  <p>
                    Replace everything in this browser with the backup
                    {pending.exportedAt ? ` from ${new Date(pending.exportedAt).toLocaleString()}` : ''}
                    {pendingContents ? ` (${pendingContents})` : ''}?
                  </p>
                  {!pendingContents && (
                    <p>This backup has no restorable sets, notes, quizzes, presentations, folders, chats or saved Create work. Restoring it leaves nothing saved here.</p>
                  )}
                  {pendingContents && !!pending.chatImagesOmitted && (
                    <p>
                      Chat pictures and audio clips aren’t included in backups ({pending.chatImagesOmitted} left out), so restored chats keep
                      their words and attachment names, but the files themselves are gone.
                    </p>
                  )}
                  {!!pending.partial?.length && (
                    <p>
                      Some items in this backup can’t be read and won’t be restored: {droppedEntryLabels(pending.partial).join('; ')}. The rest
                      of those entries will be restored.
                    </p>
                  )}
                  {pending.dropped.length > 0 && (
                    <p>
                      These parts won’t be restored: {droppedEntryLabels(pending.dropped).join('; ')}. They may be unreadable, too large, or
                      unrecognised by this version of BlankLearn.
                    </p>
                  )}
                  {needsRestoreAck && (
                    <label className="restore-ack">
                      <input type="checkbox" checked={restoreAck} onChange={(e) => setRestoreAck(e.target.checked)} />
                      {pendingContents ? 'I understand — restore the rest anyway' : 'I understand — delete what is here now'}
                    </label>
                  )}
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={dataBusy || (needsRestoreAck && !restoreAck)}
                      onClick={() => {
                        if (dataOperation) return;
                        setDataOperation(true);
                        ++backupSelection.current;
                        setConfirm(null);
                        setPending(null);
                        // A backup brings its own connections, so a saved key could go to a server the file names.
                        // The keys really are forgotten before the restore is attempted; if that
                        // forget itself refuses, the restore still runs and a refusal still
                        // reaches the learner instead of dying silently. A successful restore
                        // brings its own connections, so it shows no keys-forgotten text.
                        void (async () => {
                          try {
                            await forgetAllKeys();
                          } catch {
                            // The tab-memory keys go with the call either way; carry on.
                          }
                          try {
                            if (await restoreFullBackup(pending)) onDataReplaced();
                            else
                              setStatus({
                                ok: false,
                                text: 'The browser refused to store the backup (storage full?). Your work is unchanged, but your saved AI keys were forgotten; re-enter them in Settings → AI connections.'
                              });
                          } finally {
                            setDataOperation(false);
                          }
                        })();
                      }}
                    >
                      Replace my data
                    </button>
                    <button type="button" className="btn btn-link" autoFocus onClick={cancelConfirm}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {dataBusy && <p role="status" className="meta">Finishing the data change…</p>}
              {statusLine}
              <Row
                label="Delete all sets and progress"
                hint={setCount ? 'Every saved set and its study progress. Notes, quizzes and settings stay.' : 'No saved sets.'}
                danger
              >
                <button
                  ref={deleteSetsButton}
                  type="button"
                  className="btn btn-link btn-danger"
                  disabled={dataBusy || setCount === 0}
                  onClick={() => {
                    setTypedDelete('');
                    setConfirm('delete-sets');
                    setStatus(null);
                  }}
                >
                  Delete all sets…
                </button>
              </Row>
              {confirm === 'delete-sets' && (
                <div className="stale-note delete-sets-confirm" role="alertdialog" aria-label="Delete all sets and progress" aria-describedby="delete-sets-text" onKeyDown={onConfirmKey}>
                  <p id="delete-sets-text">
                    Delete {setCount} {setCount === 1 ? 'set and its' : 'sets and their'} study progress. This can't be undone.
                  </p>
                  <label className="settings-hint" htmlFor="delete-sets-typed">
                    Type DELETE to confirm
                  </label>
                  <input
                    id="delete-sets-typed"
                    className="text-input"
                    autoComplete="off"
                    autoFocus
                    value={typedDelete}
                    onChange={(event) => setTypedDelete(event.target.value)}
                  />
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary btn-danger-fill"
                      disabled={dataBusy || typedDelete !== 'DELETE'}
                      onClick={() => {
                        if (dataOperation) return;
                        const count = setCount;
                        onDeleteAllSets();
                        setConfirm(null);
                        // The confirm box goes and its button is disabled with no sets left.
                        focusStatus.current = true;
                        setStatus({ ok: true, text: `Deleted ${count} ${count === 1 ? 'set and its' : 'sets and their'} study progress.` });
                      }}
                    >
                      Delete sets and progress
                    </button>
                    <button type="button" className="btn btn-link" onClick={exportBackup}>
                      Export backup first
                    </button>
                    <button type="button" className="btn btn-link" onClick={cancelConfirm}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <Row label="Delete everything" hint="Every note, set, quiz, folder, chat and setting in this browser." danger>
                <button ref={deleteAllButton} type="button" className="btn btn-link btn-danger" disabled={dataBusy} onClick={() => setConfirm('delete')}>
                  Delete everything
                </button>
              </Row>
              {confirm === 'delete' && (
                <div className="stale-note" role="alertdialog" aria-label="Delete everything" onKeyDown={onConfirmKey}>
                  <p>Delete every note, set, quiz, folder, chat and setting from this browser? This can't be undone.</p>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary btn-danger-fill"
                      disabled={dataBusy}
                      onClick={() => {
                        if (dataOperation) return;
                        setDataOperation(true);
                        ++backupSelection.current;
                        setPending(null);
                        setConfirm(null);
                        void (async () => {
                          try {
                            await deleteAllData();
                            await flushClientStorage();
                            await forgetAllKeys();
                            onDataReplaced();
                          } finally {
                            setDataOperation(false);
                          }
                        })();
                      }}
                    >
                      Delete everything
                    </button>
                    <button type="button" className="btn btn-link" autoFocus onClick={cancelConfirm}>
                      Keep my data
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {section === 'ai' && (
            <section aria-label="AI connections">
              <p className="settings-hint settings-lead">
                <PrivacyNote kind="keys" lead="Connect an AI account to make notes, cards and quizzes, and to chat." onDetails={() => onSection('about')} />
              </p>
              <AiConnections ai={settings.ai} onChange={(ai) => onChange({ ...settings, ai })} />
              <Row label="When AI saves something" hint="Notes, cards and quizzes it makes for you. You can always undo.">
                <Choice<'save' | 'ask'>
                  name="confirm-saves"
                  label="When AI saves something"
                  value={settings.confirmSaves ? 'ask' : 'save'}
                  options={[
                    { id: 'save', label: 'Just save' },
                    { id: 'ask', label: 'Ask me' }
                  ]}
                  onChange={(v) => onChange({ ...settings, confirmSaves: v === 'ask' })}
                />
              </Row>
              <Row label="Explainer" hint="Answers questions with the answer first, clear steps and one next thing to study. Only explanations, never the study material itself.">
                <Choice<'on' | 'off'>
                  name="explainer"
                  label="Explainer"
                  value={settings.ai.explainerEnabled === false ? 'off' : 'on'}
                  options={[
                    { id: 'on', label: 'On' },
                    { id: 'off', label: 'Off' }
                  ]}
                  onChange={(v) => onChange({ ...settings, ai: { ...settings.ai, explainerEnabled: v === 'on' } })}
                />
              </Row>
            
              <MemorySettings ai={settings.ai} onAiChange={(ai) => onChange({ ...settings, ai })} />
            </section>
          )}

          {section === 'about' && (
            <section aria-label="About and privacy">
              <Row label="BlankLearn" hint={`Version ${version}. Open source under the Apache-2.0 licence.`}>
                <a className="btn btn-link" href={SOURCE_URL} target="_blank" rel="noreferrer noopener">
                  Source code
                </a>
                <a className="btn btn-link" href={SOURCE_URL} target="_blank" rel="noreferrer noopener">
                  Star on GitHub
                </a>
              </Row>
              <div className="settings-prose">
                <h4 className="settings-sub">Your work</h4>
                <p>
                  No account. Your notes, sets, progress, chats and settings are saved only in this browser (not in cookies, not on a
                  server) until you delete them or clear this site's data. Notes are turned into blanks and answers are checked in this browser or
                  by this site's own server, depending on where it is hosted; either way, no copy is kept. Backups are files you download and keep.
                </p>
                <h4 className="settings-sub">AI keys</h4>
                <p>
                  A key you add is remembered on this device, encrypted, until you press Forget key. Untick "Remember on this device" on a
                  shared computer and closing or reloading the tab forgets it. Keys go only to the provider they belong to: never to
                  this site's server, and never into a backup (restoring one forgets them, so you add them again). Anyone using this browser profile can use a remembered key. Connection names, server addresses and model choices are
                  saved (they aren't secret).
                </p>
                <h4 className="settings-sub">What the AI sees</h4>
                <p>
                  Your browser talks to the provider you connected directly, and that provider bills your account. It receives what you send:
                  your message or request, the notes you attach or it looks up for you, and, in Ask AI, the titles and ids of your folders, notes, sets and quizzes so answers can link to them.
                  It can save new notes, sets, quizzes and folders for you, move them, and change study settings like stars, exam dates and difficulty, each with Undo; it can never delete or overwrite your work.
                </p>
                <h4 className="settings-sub">Memory</h4>
                <p>
                  Ask AI keeps two small notebooks in this browser: its own study notes, and what you tell it about you (the name to use,
                  your level, goals and exam dates). At the start of each new chat the notebooks are sent to the provider you connected, so
                  the AI is not lost every time; changes made during a chat appear from the next one. The AI may add, change or remove memory
                  entries, each shown as a card with Undo, and you can read, edit or clear both notebooks in Settings → AI → Memory. Memory
                  holds no keys or passwords, is included in backups, and is cleared by Delete everything. One chat can turn memory off
                  from its + menu.
                </p>
                <h4 className="settings-sub">Credits</h4>
                <p>
                  Explainer style adapted from ayghri's open-source answer-style skill (MIT). Memory design adapted from Hermes Agent by
                  Nous Research (MIT).{' '}
                  <a href={`${import.meta.env.BASE_URL}third-party-licenses.txt`} target="_blank" rel="noreferrer noopener">
                    Third-party licences
                  </a>
                </p>
              </div>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

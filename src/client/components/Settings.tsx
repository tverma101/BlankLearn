import { useEffect, useRef, useState, type ReactNode } from 'react';
import { version } from '../../../package.json';
import {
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
import { downloadTextFile } from '../exportAnki';
import { routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type SettingsSection } from '../route';
import type { Appearance, NavStyle, Settings as SettingsValue } from '../settings';
import { AUTO_APPROVABLE, AUTO_APPROVE_LABELS } from '../ai/actions';
import { clampOutputTokens } from '../ai/context';
import AiConnections from './AiConnections';
import PrivacyNote from './PrivacyNote';

const SECTIONS = SETTINGS_SECTIONS.map((id) => ({ id, label: SETTINGS_LABELS[id] }));

const SOURCE_URL = 'https://github.com/tverma101/BlankLearn';

/** One setting: name and a one-line hint on the left, the control on the right. */
function Row({ label, hint, htmlFor, danger, children }: { label: string; hint?: ReactNode; htmlFor?: string; danger?: boolean; children: ReactNode }) {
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
        {hint && <p className="settings-hint">{hint}</p>}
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
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<'restore' | 'delete' | 'delete-sets' | null>(null);
  const [typedDelete, setTypedDelete] = useState('');
  const deleteSetsButton = useRef<HTMLButtonElement>(null);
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
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [goalText, setGoalText] = useState(String(settings.dailyGoal));
  const fileInput = useRef<HTMLInputElement>(null);
  const bytes = usedBytes();

  useEffect(() => {
    void isPersisted().then(setPersisted);
  }, []);

  const exportBackup = () => {
    const day = new Date().toISOString().slice(0, 10);
    const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup());
    setStatus(ok ? { ok: true, text: 'Backup downloaded.' } : { ok: false, text: 'The browser blocked the download.' });
  };

  const pickBackup = async (file: File | undefined) => {
    if (!file) return;
    const backup = file.size > 20 * 1024 * 1024 ? null : parseFullBackup(await file.text());
    if (!backup) {
      setStatus({ ok: false, text: `${file.name} isn't a BlankLearn backup. (A single set's backup goes in Library → Import set.)` });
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
      onSubmit={(event) => {
        event.preventDefault();
        const goal = Math.round(Number(goalText));
        if (!Number.isFinite(goal) || goal < 1 || goal > 500) {
          setGoalText(String(settings.dailyGoal));
          return;
        }
        onChange({ ...settings, dailyGoal: goal });
        setStatus({ ok: true, text: `Daily goal set to ${goal} answers.` });
      }}
    >
      <input
        id="daily-goal"
        className="text-input settings-num"
        type="number"
        min={1}
        max={500}
        value={goalText}
        onChange={(event) => setGoalText(event.target.value)}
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
              <Row label="Sidebar" hint="Auto shows icons only on screens narrower than 1440px.">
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
              <Row label="Daily goal" hint="Checked answers per day; the dashboard tracks it." htmlFor="daily-goal">
                {goalForm}
              </Row>
              <Row label="Focus timer" hint="25 minutes of study, then a 5 minute break. Start it from the sidebar.">
                <span className="meta">25m / 5m</span>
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
                  {setCount} {setCount === 1 ? 'set' : 'sets'} · {formatBytes(bytes)} of ~5 MB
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
              <Row label="Backup" hint="Every set, progress and settings in one file. AI keys are never included.">
                <button
                  type="button"
                  className="btn btn-link is-strong"
                  onClick={exportBackup}
                >
                  Download backup
                </button>
                <button type="button" className="btn btn-link" onClick={() => fileInput.current?.click()}>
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
                onChange={(event) => {
                  void pickBackup(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              {confirm === 'restore' && pending && (
                <div className="stale-note" role="alertdialog" aria-label="Restore backup">
                  <p>
                    Replace everything in this browser with the backup
                    {pending.exportedAt ? ` from ${new Date(pending.exportedAt).toLocaleString()}` : ''} (
                    {Object.keys(pending.entries).filter((k) => k.startsWith('blanklearn:set:')).length} sets)?
                  </p>
                  {pending.dropped.length > 0 && (
                    <>
                      <p>
                        These parts won’t be restored: {droppedEntryLabels(pending.dropped).join('; ')}. They are too large, or
                        from a newer version of BlankLearn.
                      </p>
                      <label className="restore-ack">
                        <input type="checkbox" checked={restoreAck} onChange={(e) => setRestoreAck(e.target.checked)} />I understand —
                        restore the rest anyway
                      </label>
                    </>
                  )}
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={pending.dropped.length > 0 && !restoreAck}
                      onClick={() => {
                        const ok = restoreFullBackup(pending);
                        setConfirm(null);
                        setPending(null);
                        if (ok) onDataReplaced();
                        else setStatus({ ok: false, text: 'The browser refused to store the backup (storage full?). Nothing changed.' });
                      }}
                    >
                      Replace my data
                    </button>
                    <button type="button" className="btn btn-link" onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {statusLine}
              <Row
                label="Delete all sets and progress"
                hint={setCount ? 'Every saved set and its study progress. Settings and chats stay.' : 'No saved sets.'}
                danger
              >
                <button
                  ref={deleteSetsButton}
                  type="button"
                  className="btn btn-link btn-danger"
                  disabled={setCount === 0}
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
                <div className="stale-note delete-sets-confirm" role="alertdialog" aria-label="Delete all sets and progress" aria-describedby="delete-sets-text">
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
                      disabled={typedDelete !== 'DELETE'}
                      onClick={() => {
                        const count = setCount;
                        onDeleteAllSets();
                        setConfirm(null);
                        // The confirm box goes and its button is disabled with no sets left.
                        focusStatus.current = true;
                        setStatus({ ok: true, text: `Deleted ${count} ${count === 1 ? 'set' : 'sets'} and their study progress.` });
                      }}
                    >
                      Delete sets and progress
                    </button>
                    <button type="button" className="btn btn-link" onClick={exportBackup}>
                      Export backup first
                    </button>
                    <button
                      type="button"
                      className="btn btn-link"
                      onClick={() => {
                        setConfirm(null);
                        deleteSetsButton.current?.focus();
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <Row label="Delete everything" hint="Every set, all progress, chats and settings in this browser." danger>
                <button type="button" className="btn btn-link btn-danger" onClick={() => setConfirm('delete')}>
                  Delete everything
                </button>
              </Row>
              {confirm === 'delete' && (
                <div className="stale-note" role="alertdialog" aria-label="Delete everything">
                  <p>Delete every set, all progress, the chat and settings from this browser? This can't be undone.</p>
                  <div className="btn-row">
                    <button
                      type="button"
                      className="btn btn-primary btn-danger-fill"
                      onClick={() => {
                        deleteAllData();
                        setConfirm(null);
                        onDataReplaced();
                      }}
                    >
                      Delete everything
                    </button>
                    <button type="button" className="btn btn-link" onClick={() => setConfirm(null)}>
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
                <PrivacyNote kind="keys" lead="Optional: your own AI accounts for Create and Ask AI." onDetails={() => onSection('about')} />
              </p>
              <AiConnections ai={settings.ai} onChange={(ai) => onChange({ ...settings, ai })} />
              <h4 className="settings-sub">Request size and cost</h4>
              <p className="settings-hint">
                Limits apply to Create and Ask AI. Token counts and prices are estimates, not a bill. A known model context window blocks an
                oversized send instead of cutting text.
              </p>
              <Row label="Max output tokens" hint="256 to 8192">
                <input
                  className="text-input"
                  type="number"
                  min={256}
                  max={8192}
                  step={256}
                  aria-label="Max output tokens"
                  value={settings.maxOutputTokens}
                  onChange={(event) => onChange({ ...settings, maxOutputTokens: clampOutputTokens(Number(event.target.value)) })}
                />
              </Row>
              <Row label="Ask before spending" hint="US dollars, 0 turns it off">
                <input
                  className="text-input"
                  type="number"
                  min={0}
                  max={100}
                  step={0.05}
                  aria-label="Cost warning threshold in US dollars"
                  value={settings.costWarnUsd}
                  onChange={(event) =>
                    onChange({ ...settings, costWarnUsd: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })
                  }
                />
              </Row>
              <h4 className="settings-sub">Assistant actions</h4>
              <p className="settings-hint">
                When Ask AI wants to save something, it shows a card in the chat so you can check, edit or cancel it first. You can let these run
                without asking; you can still undo them for a minute. Nothing that deletes or overwrites your data ever runs on its own.
              </p>
              {AUTO_APPROVABLE.map((tool) => {
                const auto = settings.autoApprove.includes(tool);
                return (
                  <Row key={tool} label={AUTO_APPROVE_LABELS[tool]}>
                    <Choice
                      name={`auto-${tool}`}
                      label={AUTO_APPROVE_LABELS[tool]}
                      value={auto ? 'auto' : 'ask'}
                      options={[
                        { id: 'ask', label: 'Ask first' },
                        { id: 'auto', label: 'Just do it' }
                      ]}
                      onChange={(v) =>
                        onChange({ ...settings, autoApprove: v === 'auto' ? [...settings.autoApprove.filter((t) => t !== tool), tool] : settings.autoApprove.filter((t) => t !== tool) })
                      }
                    />
                  </Row>
                );
              })}
            </section>
          )}

          {section === 'about' && (
            <section aria-label="About and privacy">
              <Row label="BlankLearn" hint={`Version ${version}. Open source under the MIT licence.`}>
                <a className="btn btn-link" href={SOURCE_URL} target="_blank" rel="noreferrer noopener">
                  Source code
                </a>
              </Row>
              <div className="settings-prose">
                <h4 className="settings-sub">Your work</h4>
                <p>
                  No account. Your notes, sets, progress, chats and settings are saved in this browser's local storage (not cookies, not a
                  server) until you delete them or clear this site's data. BlankLearn's server only turns notes into blanks and checks
                  answers; it keeps nothing. Backups are files you download and keep.
                </p>
                <h4 className="settings-sub">AI keys</h4>
                <p>
                  Keys are kept in this tab's memory, per connection. They are never saved, never in a backup or the address, and never reach
                  BlankLearn's server. Reloading or closing the tab forgets them. Connection names, server addresses and model choices are
                  saved (they aren't secret).
                </p>
                <h4 className="settings-sub">What the AI sees</h4>
                <p>
                  Your browser talks to the provider you connected directly, and that provider bills your account. It receives what you send:
                  your message or request, the notes you attach, and, in Ask AI, the titles and ids of your sets so answers can link to them.
                  Links in answers only open screens inside BlankLearn; nothing is saved or changed until you press a button.
                </p>
              </div>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

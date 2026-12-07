import { useEffect, useRef, useState } from 'react';
import {
  buildFullBackup,
  deleteAllData,
  formatBytes,
  isPersisted,
  parseFullBackup,
  requestPersistence,
  restoreFullBackup,
  usedBytes
} from '../backup';
import { downloadTextFile } from '../exportAnki';
import type { SettingsSection } from '../route';
import type { Settings as SettingsValue } from '../settings';
import AiConnections from './AiConnections';

const SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: 'general', label: 'Study' },
  { id: 'data', label: 'Your data' },
  { id: 'ai', label: 'AI connections' },
  { id: 'privacy', label: 'Privacy' }
];

type Props = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  settings: SettingsValue;
  onChange: (settings: SettingsValue) => void;
  setCount: number;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  /** Storage was replaced or wiped: reload everything from it. */
  onDataReplaced: () => void;
};

/** Preferences, this browser's saved data, AI connections and how privacy works, one section at a time. */
export default function Settings({ section, onSection, settings, onChange, setCount, theme, onToggleTheme, onDataReplaced }: Props) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<'restore' | 'delete' | null>(null);
  const [pending, setPending] = useState<ReturnType<typeof parseFullBackup>>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [goalText, setGoalText] = useState(String(settings.dailyGoal));
  const fileInput = useRef<HTMLInputElement>(null);
  const bytes = usedBytes();

  useEffect(() => {
    void isPersisted().then(setPersisted);
  }, []);

  const pickBackup = async (file: File | undefined) => {
    if (!file) return;
    const backup = file.size > 20 * 1024 * 1024 ? null : parseFullBackup(await file.text());
    if (!backup) {
      setStatus({ ok: false, text: `${file.name} isn't a BlankLearn backup. (A single set's backup goes in Library → Import set.)` });
      return;
    }
    setPending(backup);
    setConfirm('restore');
    setStatus(null);
  };

  return (
    <section className="settings" aria-labelledby="settings-heading">
      <h2 id="settings-heading" className="page-title">
        settings
      </h2>
      <nav className="settings-tabs" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`mode-tab${section === s.id ? ' is-active' : ''}`}
            aria-current={section === s.id ? 'page' : undefined}
            onClick={() => onSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>

      {section === 'general' && (
      <section className="settings-block" aria-label="Study">
        <form
          className="settings-row"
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
          <label htmlFor="daily-goal" className="settings-label">
            Daily goal <span className="meta">checked answers per day</span>
          </label>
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
        <div className="settings-row">
          <span className="settings-label">Theme</span>
          <button type="button" className="btn btn-link" onClick={onToggleTheme}>
            {theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
          </button>
        </div>
      </section>
      )}

      {section === 'data' && (
      <section className="settings-block" aria-label="Your data">
        <p className="meta">
          Saved automatically in this browser, not on a server. Download a backup to keep a copy or move devices.{' '}
          <button type="button" className="btn btn-link" onClick={() => onSection('privacy')}>
            Details
          </button>
        </p>
        <p className="meta">
          {setCount} {setCount === 1 ? 'set' : 'sets'} · {formatBytes(bytes)} used of about 5 MB
          {persisted === true ? ' · protected from automatic clean-up' : ''}
        </p>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-link is-strong"
            onClick={() => {
              const day = new Date().toISOString().slice(0, 10);
              const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup());
              setStatus(ok ? { ok: true, text: 'Backup downloaded.' } : { ok: false, text: 'The browser blocked the download.' });
            }}
          >
            Download backup
          </button>
          <button type="button" className="btn btn-link" onClick={() => fileInput.current?.click()}>
            Restore backup
          </button>
          {persisted === false && (
            <button
              type="button"
              className="btn btn-link"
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
          <button type="button" className="btn btn-link btn-danger" onClick={() => setConfirm('delete')}>
            Delete everything
          </button>
        </div>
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
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary"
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
        {status && (
          <p className={status.ok ? 'meta export-status' : 'field-error'} role="status">
            {status.text}
          </p>
        )}
      </section>
      )}

      {section === 'ai' && (
        <section className="settings-block" aria-label="AI connections">
          <p className="meta">
            Optional. Connect your own AI accounts to create sets and ask questions; pick which models show up in the model picker. Keys
            stay in this tab's memory only.{' '}
            <button type="button" className="btn btn-link" onClick={() => onSection('privacy')}>
              How keys are handled
            </button>
          </p>
          <AiConnections ai={settings.ai} onChange={(ai) => onChange({ ...settings, ai })} />
        </section>
      )}

      {section === 'privacy' && (
        <section className="settings-block settings-prose" aria-label="Privacy">
          <h3 className="pickup-head">your work</h3>
          <p>
            No account. Your notes, sets, progress, chats and settings are saved in this browser's local storage (not cookies, not a
            server) until you delete them or clear this site's data. BlankLearn's server only turns notes into blanks and checks answers;
            it keeps nothing. Backups are files you download and keep.
          </p>
          <h3 className="pickup-head">ai keys</h3>
          <p>
            Keys are kept in this tab's memory, per connection. They are never saved, never in a backup or the address, and never reach
            BlankLearn's server. Reloading or closing the tab forgets them. Connection names, server addresses and model choices are saved
            (they aren't secret).
          </p>
          <h3 className="pickup-head">what the ai sees</h3>
          <p>
            Your browser talks to the provider you connected directly, and that provider bills your account. It receives what you send:
            your message or request, the notes you attach, and, in Ask AI, the titles and ids of your sets so answers can link to them.
            Links in answers only open screens inside BlankLearn; nothing is saved or changed until you press a button.
          </p>
        </section>
      )}
    </section>
  );
}

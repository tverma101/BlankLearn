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
import type { Settings as SettingsValue } from '../settings';
import AiSetup from './AiSetup';

type Props = {
  settings: SettingsValue;
  onChange: (settings: SettingsValue) => void;
  setCount: number;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  /** Storage was replaced or wiped: reload everything from it. */
  onDataReplaced: () => void;
};

/** Preferences, this browser's saved data, and the bring-your-own-key AI setup. */
export default function Settings({ settings, onChange, setCount, theme, onToggleTheme, onDataReplaced }: Props) {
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

      <section className="settings-block" aria-labelledby="study-settings">
        <h3 id="study-settings" className="pickup-head">
          study
        </h3>
        <div className="rule" aria-hidden="true" />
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

      <section className="settings-block" aria-labelledby="data-settings">
        <h3 id="data-settings" className="pickup-head">
          your data
        </h3>
        <div className="rule" aria-hidden="true" />
        <p className="meta">
          No account needed. Your notes, sets, progress and chat are saved automatically in this browser's local storage
          (not cookies, and not on a server). They stay until you delete them or clear this site's data. Download a backup
          to keep a copy or move to another device.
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

      <section className="settings-block" aria-labelledby="ai-settings">
        <h3 id="ai-settings" className="pickup-head">
          ai (bring your own key)
        </h3>
        <div className="rule" aria-hidden="true" />
        <p className="meta">
          Optional. Connect your own AI account to chat about your notes, make flashcards, explain ideas and build memory
          tricks. Everything else in BlankLearn works without it.
        </p>
        <AiSetup ai={settings.ai} onChange={(ai) => onChange({ ...settings, ai })} />
      </section>
    </section>
  );
}

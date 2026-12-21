/**
 * Settings → AI → Memory: the switches, both stores with character meters,
 * hand editing, and a clear with Undo. Memory itself lives in ai/memory.ts;
 * the switches here are part of the AI settings.
 */

import { useEffect, useRef, useState } from 'react';
import type { AiSettings } from '../ai/connections';
import {
  applyMemoryOp,
  buildSnapshot,
  clearedMemoryState,
  entriesOf,
  limitOf,
  loadMemoryState,
  looksLikeSecret,
  normalizeEntry,
  saveMemoryState,
  storeLabel,
  storeUsage,
  useMemoryState,
  MEMORY_LIMIT_RANGE,
  USER_LIMIT_RANGE,
  type MemoryTarget
} from '../ai/memory';

type Props = {
  ai: AiSettings;
  onAiChange: (ai: AiSettings) => void;
};

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="conn-switch">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{checked ? 'On' : 'Off'}</span>
    </span>
  );
}

/** A switch row whose words are part of its label, so tapping them toggles it. */
function SwitchRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="settings-row settings-switch-row">
      <span className="settings-text">
        <span className="settings-label">{label}</span>
        <p className="settings-hint">{hint}</p>
      </span>
      <span className="settings-control">
        <Switch label={label} checked={checked} onChange={onChange} />
      </span>
    </label>
  );
}

function Row({ label, hint, danger, children }: { label: string; hint?: React.ReactNode; danger?: boolean; children: React.ReactNode }) {
  return (
    <div className={`settings-row${danger ? ' is-danger' : ''}`}>
      <div className="settings-text">
        <span className="settings-label">{label}</span>
        {hint && <p className="settings-hint">{hint}</p>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

export default function MemorySettings({ ai, onAiChange }: Props) {
  const state = useMemoryState();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [undoRun, setUndoRun] = useState<(() => void) | null>(null);
  const [editing, setEditing] = useState<{ target: MemoryTarget; original: string } | null>(null);
  const [editText, setEditText] = useState('');
  const [addTarget, setAddTarget] = useState<MemoryTarget>('user');
  const [addText, setAddText] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [memoryLimitText, setMemoryLimitText] = useState(String(state.memoryLimit));
  const [userLimitText, setUserLimitText] = useState(String(state.userLimit));
  const clearButton = useRef<HTMLButtonElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (document.activeElement?.getAttribute('aria-label') !== 'Memory size in characters') setMemoryLimitText(String(state.memoryLimit));
    if (document.activeElement?.getAttribute('aria-label') !== 'About you size in characters') setUserLimitText(String(state.userLimit));
  }, [state.memoryLimit, state.userLimit]);

  const say = (ok: boolean, text: string, undo?: () => void) => {
    setStatus({ ok, text });
    setUndoRun(() => undo ?? null);
  };

  useEffect(() => {
    if (editing && !entriesOf(state, editing.target).includes(editing.original)) {
      setEditing(null);
      say(false, 'This entry changed or was removed. Reopen it to edit the latest version.');
    }
  }, [state, editing]);

  const setLimit = (target: MemoryTarget, text: string) => {
    const range = target === 'memory' ? MEMORY_LIMIT_RANGE : USER_LIMIT_RANGE;
    const value = Math.round(Number(text));
    if (!Number.isFinite(value) || value < range.min || value > range.max) {
      say(false, `Enter a whole number from ${range.min} to ${range.max} characters.`);
      return;
    }
    saveMemoryState(target === 'memory' ? { ...state, memoryLimit: value } : { ...state, userLimit: value });
    say(true, `${storeLabel(target)} size set to ${value} characters.`);
  };

  const addEntry = () => {
    const result = applyMemoryOp(state, { action: 'add', target: addTarget, content: addText });
    if (!result.ok) {
      say(false, result.error);
      return;
    }
    if (result.duplicate) {
      say(true, 'That is already remembered.');
      return;
    }
    saveMemoryState(result.state);
    setAddText('');
    say(true, `Saved to ${storeLabel(addTarget)}.`);
  };

  const saveEdit = (target: MemoryTarget, original: string) => {
    const current = loadMemoryState();
    const index = entriesOf(current, target).indexOf(original);
    if (index < 0) {
      setEditing(null);
      say(false, 'This entry changed or was removed. Reopen it to edit the latest version.');
      return;
    }
    const content = normalizeEntry(editText);
    if (!content) {
      say(false, 'An entry cannot be empty.');
      return;
    }
    if (looksLikeSecret(content)) {
      say(false, 'That looks like a secret or key, so it was not saved. Memory never holds passwords, keys or tokens.');
      return;
    }
    const entries = entriesOf(current, target).map((e, i) => (i === index ? content : e));
    if (entries.some((e, i) => i !== index && e.toLowerCase() === content.toLowerCase())) {
      say(false, 'Another entry already has that text.');
      return;
    }
    if (storeUsage(entries) > limitOf(current, target)) {
      say(false, `That would take ${storeLabel(target)} over its ${limitOf(current, target)} character limit. Shorten it, or remove another entry first.`);
      return;
    }
    saveMemoryState(target === 'user' ? { ...current, user: entries } : { ...current, memory: entries });
    setEditing(null);
    say(true, 'Entry updated.');
  };

  const deleteEntry = (target: MemoryTarget, index: number) => {
    const before = loadMemoryState();
    const entries = entriesOf(before, target).filter((_, i) => i !== index);
    saveMemoryState(target === 'user' ? { ...before, user: entries } : { ...before, memory: entries });
    setEditing(null);
    say(true, 'Entry deleted.', () => saveMemoryState(before));
  };

  const clearAll = () => {
    const before = loadMemoryState();
    saveMemoryState(clearedMemoryState(before));
    setConfirmClear(false);
    setEditing(null);
    say(true, 'Memory cleared.', () => {
      saveMemoryState(before);
      requestAnimationFrame(() => clearButton.current?.focus());
    });
    requestAnimationFrame(() => undoButton.current?.focus());
  };

  /** Close the clear confirmation and put focus back on the button that opened it. */
  const cancelClear = () => {
    setConfirmClear(false);
    // The button is disabled while the dialog is open, and a disabled button
    // cannot take focus: wait for the re-render that enables it.
    requestAnimationFrame(() => clearButton.current?.focus());
  };
  const onClearKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelClear();
      return;
    }
    // Keep Tab inside the confirmation: focus that can leave it strands the learner.
    if (event.key !== 'Tab') return;
    const focusables = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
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

  const snapshotChars = buildSnapshot(state).length;
  const hasEntries = state.memory.length > 0 || state.user.length > 0;

  const storeSection = (target: MemoryTarget) => {
    const entries = entriesOf(state, target);
    const limit = limitOf(state, target);
    const usage = storeUsage(entries);
    const over = usage > limit;
    return (
      <section key={target} className="mem-store" aria-label={storeLabel(target)}>
        <h5 className="settings-sub mem-store-title">{storeLabel(target)}</h5>
        <p className="settings-hint mem-meter-line">
          <meter className="mem-meter" value={Math.min(usage, limit)} max={limit} aria-label={`${storeLabel(target)} used`} />
          <span role="status">
            {usage.toLocaleString('en-US')} of {limit.toLocaleString('en-US')} characters{over ? ' — over the limit; remove entries to save more' : ''}
          </span>
        </p>
        {entries.length === 0 ? (
          <p className="settings-hint">Nothing here yet.</p>
        ) : (
          <ul className="mem-entries">
            {entries.map((entry, index) =>
              editing?.target === target && editing.original === entry ? (
                <li key={index} className="mem-entry mem-editing">
                  <label className="sr-only" htmlFor={`mem-edit-${target}`}>
                    Edit entry
                  </label>
                  <textarea
                    id={`mem-edit-${target}`}
                    className="text-input mem-textarea"
                    value={editText}
                    autoFocus
                    rows={2}
                    onChange={(event) => setEditText(event.target.value)}
                  />
                  <span className="mem-entry-actions">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => saveEdit(target, entry)}>
                      Save entry
                    </button>
                    <button type="button" className="btn btn-link btn-sm" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </span>
                </li>
              ) : (
                <li key={index} className="mem-entry">
                  <span className="mem-entry-text">{entry}</span>
                  <span className="mem-entry-actions">
                    <button
                      type="button"
                      className="btn btn-link btn-sm"
                      aria-label={`Edit ${storeLabel(target)} entry: ${entry}`}
                      onClick={() => {
                        setEditing({ target, original: entry });
                        setEditText(entry);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-link btn-sm"
                      aria-label={`Delete ${storeLabel(target)} entry: ${entry}`}
                      onClick={() => deleteEntry(target, index)}
                    >
                      Delete
                    </button>
                  </span>
                </li>
              )
            )}
          </ul>
        )}
      </section>
    );
  };

  return (
    <section className="mem-settings" aria-label="Memory">
      <h4 className="settings-sub">Memory</h4>
      <p className="settings-hint settings-lead">
        Memory is sent to your chosen AI provider at the start of each chat, so the AI isn’t lost every time you start a new chat. It is
        saved only in this browser, in one small notebook each for its own notes and for what you tell it about you. You can read, edit or
        clear it here any time. Memory only takes effect when an AI connection is set up above.
      </p>
      <SwitchRow
        label="Use memory"
        hint="Send the memory snapshot at the start of each new Ask AI chat."
        checked={ai.memoryEnabled !== false}
        onChange={(on) => onAiChange({ ...ai, memoryEnabled: on })}
      />
      <SwitchRow
        label="Let the AI update memory"
        hint="When off, the AI can read memory but is not offered the tool that saves to it."
        checked={ai.memoryWriteEnabled !== false}
        onChange={(on) => onAiChange({ ...ai, memoryWriteEnabled: on })}
      />
      <SwitchRow
        label="Let the AI search past chats"
        hint="The AI can look through your saved Ask AI conversations when you refer to an earlier chat."
        checked={ai.memorySearchEnabled !== false}
        onChange={(on) => onAiChange({ ...ai, memorySearchEnabled: on })}
      />

      {storeSection('memory')}
      {storeSection('user')}

      <div className="mem-add">
        <h5 className="settings-sub mem-store-title">Add an entry</h5>
        <div className="mem-add-row">
          <label className="sr-only" htmlFor="mem-add-store">
            Where to save the entry
          </label>
          <select id="mem-add-store" className="text-input mem-select" value={addTarget} onChange={(event) => setAddTarget(event.target.value as MemoryTarget)}>
            <option value="user">About you</option>
            <option value="memory">Memory</option>
          </select>
          <label className="sr-only" htmlFor="mem-add-text">
            New entry
          </label>
          <input
            id="mem-add-text"
            className="text-input mem-add-input"
            value={addText}
            placeholder="One short line, e.g. Exam is on 12 June"
            onChange={(event) => setAddText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addEntry();
              }
            }}
          />
          <button type="button" className="btn btn-outline btn-sm" disabled={!addText.trim()} onClick={addEntry}>
            Add entry
          </button>
        </div>
      </div>

      <Row label="Memory size" hint={`${MEMORY_LIMIT_RANGE.min} to ${MEMORY_LIMIT_RANGE.max} characters. Shorter keeps chats cheaper; longer remembers more.`}>
        <form
          className="settings-inline"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setLimit('memory', memoryLimitText);
          }}
        >
          <input
            id="mem-limit-memory"
            aria-label="Memory size in characters"
            className="text-input settings-num"
            type="number"
            min={MEMORY_LIMIT_RANGE.min}
            max={MEMORY_LIMIT_RANGE.max}
            value={memoryLimitText}
            onChange={(event) => setMemoryLimitText(event.target.value)}
          />
          <button type="submit" className="btn btn-link" disabled={memoryLimitText === String(state.memoryLimit)}>
            Save
          </button>
        </form>
      </Row>
      <Row label="About you size" hint={`${USER_LIMIT_RANGE.min} to ${USER_LIMIT_RANGE.max} characters.`}>
        <form
          className="settings-inline"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setLimit('user', userLimitText);
          }}
        >
          <input
            id="mem-limit-user"
            aria-label="About you size in characters"
            className="text-input settings-num"
            type="number"
            min={USER_LIMIT_RANGE.min}
            max={USER_LIMIT_RANGE.max}
            value={userLimitText}
            onChange={(event) => setUserLimitText(event.target.value)}
          />
          <button type="submit" className="btn btn-link" disabled={userLimitText === String(state.userLimit)}>
            Save
          </button>
        </form>
      </Row>

      <Row label="Sent with each new chat" hint="The frozen snapshot and its guidance, before your message.">
        <span className="meta">{ai.memoryEnabled === false ? 'Memory is off' : `${snapshotChars} characters of entries`}</span>
      </Row>

      {status && (
        <p className={status.ok ? 'meta export-status' : 'field-error'} role="status">
          {status.text}{' '}
          {undoRun && (
            <button
              ref={undoButton}
              type="button"
              className="btn btn-link btn-sm"
              onClick={() => {
                undoRun();
                setUndoRun(null);
                setStatus({ ok: true, text: 'Undone.' });
              }}
            >
              Undo
            </button>
          )}
        </p>
      )}

      <Row label="Clear memory" hint="Deletes both stores. You can undo right after." danger>
        <button ref={clearButton} type="button" className="btn btn-link btn-danger" disabled={!hasEntries || confirmClear} onClick={() => setConfirmClear(true)}>
          Clear memory…
        </button>
      </Row>
      {confirmClear && (
        <div className="stale-note" role="alertdialog" aria-label="Clear memory" onKeyDown={onClearKey}>
          <p>Clear all memory entries? The AI will start every new chat blank.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary btn-danger-fill" autoFocus onClick={clearAll}>
              Clear memory
            </button>
            <button type="button" className="btn btn-link" onClick={cancelClear}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { autoCapitals } from '../autoCapitals';
import { fetchCards } from '../api';
import { cleanCardField, MAX_CARD_FIELD } from '../cardIO';
import { plainTerm, type CardPair } from '../cardNotes';
import { loadProgress } from '../studyStore';

export type EditorSet = { id: string; title: string; sourceMarkdown: string };

type Row = CardPair & { keep: boolean };

type Props = {
  cards: readonly CardPair[];
  sets: readonly EditorSet[];
  /** Add to this set by default; null makes a new set. */
  defaultSetId: string | null;
  defaultTitle: string;
  onCreate: (cards: CardPair[], title: string) => void;
  onAdd: (setId: string, cards: CardPair[]) => void;
  /** The reply is still arriving: new rows keep coming, and saving waits. */
  streaming?: boolean;
  /** The save button's words for this many cards; defaults to "Save N cards & study". */
  saveLabel?: (count: number, adding: boolean) => string;
  /** Shows a Cancel button (an assistant action card). */
  onCancel?: () => void;
  /** Hides the save row; the caller saves, reading the chosen cards from onChosenChange. */
  hideSave?: boolean;
  /** Called with the checked, valid cards whenever the rows change. */
  onChosenChange?: (cards: CardPair[]) => void;
};

/** Why a row can't be saved as it stands, or what saving will do to it. */
function rowProblem(r: CardPair): string | null {
  if (!r.term.trim()) return 'needs a term';
  if (!r.definition.trim()) return 'needs a definition';
  if (r.term.trim().length > MAX_CARD_FIELD || r.definition.trim().length > MAX_CARD_FIELD) return `clipped to ${MAX_CARD_FIELD.toLocaleString('en')} characters`;
  return null;
}

/**
 * AI-made cards, checked before they're saved: untick, edit or drop rows,
 * see which terms the target set already has, then save as a new set or add
 * to an existing one.
 */
export default function CardEditor({ cards, sets, defaultSetId, defaultTitle, onCreate, onAdd, streaming = false, saveLabel, onCancel, hideSave = false, onChosenChange }: Props) {
  const [rows, setRows] = useState<Row[]>(() => cards.map((c) => ({ ...c, keep: true })));
  // Cards arrive while the reply streams: add the new ones, and leave rows already edited alone.
  // Before paint, like the report below, so a save can never run on cards the learner sees but the caller hasn't got.
  const [taken, setTaken] = useState(cards.length);
  useLayoutEffect(() => {
    if (cards.length <= taken) return;
    setRows((list) => [...list, ...cards.slice(taken).map((c) => ({ ...c, keep: true }))]);
    setTaken(cards.length);
  }, [cards, taken]);
  const [target, setTarget] = useState<string>(defaultSetId && sets.some((s) => s.id === defaultSetId) ? defaultSetId : '');
  const [title, setTitle] = useState(defaultTitle);
  const [have, setHave] = useState<Set<string>>(new Set());

  useEffect(() => {
    const set = sets.find((s) => s.id === target);
    if (!set) {
      setHave(new Set());
      return;
    }
    let live = true;
    fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: loadProgress(set.id).edits })
      .then(({ cards: existing }) => live && setHave(new Set(existing.map((c) => plainTerm(c.term)))))
      .catch(() => live && setHave(new Set()));
    return () => {
      live = false;
    };
  }, [target, sets]);

  const dupes = useMemo(() => {
    const seen = new Set<string>();
    return rows.map((r) => {
      const key = plainTerm(r.term);
      const reason = have.has(key) ? 'already in set' : seen.has(key) ? 'repeated' : null;
      seen.add(key);
      return reason;
    });
  }, [rows, have]);

  const problems = rows.map(rowProblem);
  const chosen = rows.filter((r, i) => r.keep && !dupes[i] && r.term.trim() && r.definition.trim());
  const edit = (i: number, patch: Partial<Row>) => setRows((list) => list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = () => {
    const pairs = chosen.map(({ term, definition }) => ({ term: cleanCardField(term), definition: cleanCardField(definition) }));
    if (target) onAdd(target, pairs);
    else onCreate(pairs, title.trim() || 'AI cards');
  };

  const chosenPairs = chosen.map(({ term, definition }) => ({ term: cleanCardField(term), definition: cleanCardField(definition) }));
  const chosenKey = JSON.stringify(chosenPairs);
  useLayoutEffect(() => {
    if (hideSave) onChosenChange?.(JSON.parse(chosenKey) as CardPair[]);
    // chosenKey carries the cards; the callback itself is the caller's latest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideSave, chosenKey]);

  return (
    <div className="card-editor" {...autoCapitals}>
      <table className="ce-table">
        <thead>
          <tr>
            <th scope="col" className="ce-keep">
              <span className="sr-only">Keep</span>
            </th>
            <th scope="col">Term</th>
            <th scope="col">Definition</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={!r.keep || dupes[i] ? 'is-off' : undefined}>
              <td className="ce-keep">
                <input
                  type="checkbox"
                  checked={r.keep && !dupes[i]}
                  disabled={Boolean(dupes[i])}
                  aria-label={`Keep card ${i + 1}`}
                  onChange={(event) => edit(i, { keep: event.target.checked })}
                />
              </td>
              <td>
                <input className="ce-input" value={r.term} aria-label={`Term ${i + 1}`} onChange={(event) => edit(i, { term: event.target.value })} />
                {dupes[i] && <span className="ce-flag">{dupes[i]}</span>}
                {!dupes[i] && problems[i] && <span className={`ce-flag${problems[i]?.startsWith('needs') ? ' is-bad' : ''}`}>{problems[i]}</span>}
              </td>
              <td>
                <textarea
                  className="ce-input"
                  rows={1}
                  value={r.definition}
                  aria-label={`Definition ${i + 1}`}
                  onChange={(event) => edit(i, { definition: event.target.value })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="meta ce-count" aria-live="polite">
        {rows.length} {rows.length === 1 ? 'card' : 'cards'}
        {streaming ? ' so far' : ''} · {chosen.length} selected
      </p>
      {!hideSave && (
      <div className="ce-save">
        <label className="sr-only" htmlFor="ce-target">
          Save to
        </label>
        <select id="ce-target" className="text-input ce-target" value={target} onChange={(event) => setTarget(event.target.value)}>
          <option value="">New set</option>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>
              Add to {s.title}
            </option>
          ))}
        </select>
        {!target && (
          <>
            <label className="sr-only" htmlFor="ce-title">
              New set title
            </label>
            <input id="ce-title" className="text-input ce-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
          </>
        )}
        <button type="button" className="btn btn-primary" disabled={streaming || !chosen.length} onClick={save}>
          {streaming ? 'Writing…' : saveLabel ? saveLabel(chosen.length, Boolean(target)) : `Save ${chosen.length} ${chosen.length === 1 ? 'card' : 'cards'} & study`}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-link" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      )}
    </div>
  );
}

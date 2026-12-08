import { useState } from 'react';
import { STATE_LABEL, type ActionRecord } from '../ai/actions';
import type { CardPair } from '../cardIO';
import CardEditor, { type EditorSet } from './CardEditor';
import Markdown from './Markdown';

/** Rows a cards preview shows before "+N more". */
const PREVIEW_ROWS = 3;

/** A reply's cards as a short preview: count, first rows, and what to do with them. */
export function CardsPreview({ cards, streaming, onSave }: { cards: readonly CardPair[]; streaming?: boolean; onSave?: () => void }) {
  const more = cards.length - PREVIEW_ROWS;
  return (
    <div className="chat-cards" role="group" aria-label={`${cards.length} cards`}>
      <ul className="chat-cards-rows">
        {cards.slice(0, PREVIEW_ROWS).map((c, i) => (
          <li key={i}>
            <span className="chat-cards-term">{c.term}</span>
            <span className="chat-cards-def">{c.definition}</span>
          </li>
        ))}
      </ul>
      <p className="chat-cards-foot">
        <span className="meta" aria-live={streaming ? 'polite' : undefined}>
          {cards.length} cards{streaming ? ' so far…' : ''}
          {more > 0 && ` · +${more} more`}
        </span>
        {onSave && (
          <button type="button" className="btn btn-link is-strong" onClick={onSave}>
            Save to a set
          </button>
        )}
      </p>
    </div>
  );
}

/** A write waiting for the learner: the tool and its checked input. */
export type PendingWrite = { tool: string; input: unknown };

/** The learner's answer to a proposed write: what to run (possibly edited or retargeted), or no. */
export type Decision = { ok: true; tool: string; input: unknown } | { ok: false };

type Props = {
  action: ActionRecord;
  /** Present while the action waits for the learner. */
  pending?: PendingWrite;
  onDecide?: (decision: Decision) => void;
  sets: readonly EditorSet[];
  /** Shown while Undo is still offered. */
  onUndo?: () => void;
};

const cardsOf = (input: unknown): CardPair[] => {
  const cards = (input as { cards?: unknown })?.cards;
  return Array.isArray(cards) ? (cards as CardPair[]) : [];
};

/**
 * One tool call in the transcript (AI-6): what the AI wants to do or did, in
 * the registry's words, with its state. A write waits here for the learner:
 * cards can be checked and edited in the same editor as any AI cards, notes
 * are shown before they are saved, and nothing runs until they say so.
 */
export default function ActionCard({ action, pending, onDecide, sets, onUndo }: Props) {
  const [editing, setEditing] = useState(false);
  const label = action.undone ? 'Undone' : STATE_LABEL[action.state];
  const state = action.undone ? 'undone' : action.state;
  const cards = pending ? cardsOf(pending.input) : [];
  const input = (pending?.input ?? {}) as { title?: string; setId?: string; markdown?: string };
  const cancel = () => onDecide?.({ ok: false });

  if (!action.write && !pending) {
    // Reads only look at the learner's own data: one quiet line.
    return (
      <p className={`action-read is-${state}`}>
        <span className="action-dot" aria-hidden="true" />
        <span>{action.summary}</span>
        {action.state === 'failed' && action.detail && <span className="meta"> · {action.detail}</span>}
      </p>
    );
  }

  return (
    <div className={`action-card is-${state}`} role="group" aria-label={`${label}: ${action.summary}`}>
      <p className="action-head">
        <span className="action-state">{label}</span>
        <span className="action-summary">{action.summary}</span>
      </p>
      {action.detail && <p className="meta action-detail">{action.detail}</p>}

      {pending && cards.length > 0 &&
        (editing ? (
          <CardEditor
            cards={cards}
            sets={sets}
            defaultSetId={pending.tool === 'add_cards' ? (input.setId ?? null) : null}
            defaultTitle={input.title ?? 'AI cards'}
            saveLabel={(n, adding) => `${adding ? 'Add' : 'Create set with'} ${n} ${n === 1 ? 'card' : 'cards'}`}
            onCreate={(pairs, title) => onDecide?.({ ok: true, tool: 'create_set', input: { title, cards: pairs } })}
            onAdd={(setId, pairs) => onDecide?.({ ok: true, tool: 'add_cards', input: { setId, cards: pairs } })}
            onCancel={cancel}
          />
        ) : (
          <>
            <CardsPreview cards={cards} />
            <div className="action-buttons">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
                {pending.tool === 'add_cards' ? 'Add' : 'Create'}
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(true)}>
                Edit
              </button>
              <button type="button" className="btn btn-link" onClick={cancel}>
                Cancel
              </button>
            </div>
          </>
        ))}

      {pending && pending.tool === 'create_notes_set' && (
        <>
          <div className="action-notes" tabIndex={0} aria-label="The notes it would save">
            <Markdown text={input.markdown ?? ''} />
          </div>
          <div className="action-buttons">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
              Create set
            </button>
            <button type="button" className="btn btn-link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      )}

      {onUndo && (
        <div className="action-buttons">
          <button type="button" className="btn btn-outline btn-sm" onClick={onUndo}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}

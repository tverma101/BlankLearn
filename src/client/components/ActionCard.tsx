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
  const input = (pending?.input ?? {}) as {
    title?: string;
    setId?: string;
    markdown?: string;
    folderId?: string | null;
    questions?: Array<{ prompt: string; choices: string[] }>;
    packs?: Array<{ folder?: { name?: string }; note?: { title?: string }; set?: { title?: string }; quiz?: { title?: string } }>;
  };
  const cancel = () => onDecide?.({ ok: false });
  const saveLabel = pending?.tool === 'add_cards' ? 'Add' : pending?.tool === 'create_note' ? 'Save note' : pending?.tool === 'create_quiz' ? 'Save quiz' : pending?.tool === 'create_folder' ? 'Create folder' : pending?.tool === 'move_to_folder' ? 'Move' : pending?.tool === 'create_study_packs' ? 'Save all' : 'Create';

  const packs = input.packs ?? [];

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
            onCreate={(pairs, title) => onDecide?.({ ok: true, tool: 'create_set', input: { title, cards: pairs, ...(input.folderId ? { folderId: input.folderId } : {}) } })}
            onAdd={(setId, pairs) => onDecide?.({ ok: true, tool: 'add_cards', input: { setId, cards: pairs } })}
            onCancel={cancel}
          />
        ) : (
          <>
            <CardsPreview cards={cards} />
            <div className="action-buttons">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
                {saveLabel}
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

      {pending && (pending.tool === 'create_notes_set' || pending.tool === 'create_note') && (
        <>
          <div className="action-notes" tabIndex={0} aria-label="The notes it would save">
            <Markdown text={input.markdown ?? ''} />
          </div>
          <div className="action-buttons">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
              {saveLabel}
            </button>
            <button type="button" className="btn btn-link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      )}

      {pending && pending.tool === 'create_quiz' && input.questions && (
        <>
          <ul className="action-questions">
            {input.questions.slice(0, 3).map((q, i) => (
              <li key={i}>{q.prompt}</li>
            ))}
          </ul>
          {input.questions.length > 3 && <p className="meta">+{input.questions.length - 3} more</p>}
          <div className="action-buttons">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
              {saveLabel}
            </button>
            <button type="button" className="btn btn-link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      )}


      {pending && pending.tool === 'create_study_packs' && packs.length > 0 && (
        <>
          <ul className="action-questions">
            {packs.slice(0, 4).map((pack, i) => {
              const name = pack.folder?.name ?? pack.note?.title ?? pack.set?.title ?? pack.quiz?.title ?? `Pack ${i + 1}`;
              const parts = [pack.note ? 'note' : '', pack.set ? 'set' : '', pack.quiz ? 'quiz' : ''].filter(Boolean).join(', ') || 'folder only';
              return (
                <li key={i}>
                  {name} — {parts}
                </li>
              );
            })}
          </ul>
          {packs.length > 4 && <p className="meta">+{packs.length - 4} more</p>}
          <div className="action-buttons">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
              {saveLabel}
            </button>
            <button type="button" className="btn btn-link" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      )}

      {pending && !cards.length && pending.tool !== 'create_notes_set' && pending.tool !== 'create_note' && pending.tool !== 'create_quiz' && pending.tool !== 'create_study_packs' && (
        <div className="action-buttons">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onDecide?.({ ok: true, tool: pending.tool, input: pending.input })}>
            {saveLabel}
          </button>
          <button type="button" className="btn btn-link" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}

      {(onUndo || (action.href && action.state === 'done' && !action.undone)) && (
        <div className="action-buttons">
          {action.href && action.state === 'done' && !action.undone && (
            <a className="btn btn-link is-strong" href={action.href}>
              Open
            </a>
          )}
          {onUndo && (
            <button type="button" className="btn btn-outline btn-sm" onClick={onUndo}>
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

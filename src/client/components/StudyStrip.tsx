import { useEffect, useState, type ReactNode } from 'react';
import { fetchCards } from '../api';
import { modeShortfall, type ModeCard } from '../games';
import { STUDY_MODE_IDS, type StudyModeId } from '../modes';
import type { Note } from '../notes';
import { noteMarkdown } from '../notes';
import { loadProgress } from '../studyStore';
import type { Quiz } from '../quizzes';
import type { RecentQuiz } from '../recent';
import { quizToCards } from '../studyNav';
import ModeChips from './ModeChips';
import StudyMenu from './StudyMenu';
import '../styles/study.css';

/**
 * The shared study affordances of the item pages and both hubs. A mode an
 * item cannot run yet stays listed, with the reason, instead of disappearing.
 */

export type StudyItemChoice =
  | { kind: 'set'; id: string }
  | { kind: 'note'; id: string }
  | { kind: 'quiz'; id: string };

/**
 * The cards an item would study with, for readiness checks: a set's own
 * cards (with saved edits), a note's cards without making the set yet, or
 * a quiz converted to cards. Null while a set's cards are still loading.
 */
export function useItemCards(
  choice: StudyItemChoice | null,
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  quizzes: readonly Quiz[]
): ModeCard[] | null {
  const set = choice?.kind === 'set' ? sets.find((s) => s.id === choice.id) ?? null : null;
  const note = choice?.kind === 'note' ? notes.find((n) => n.id === choice.id) ?? null : null;
  const quiz = choice?.kind === 'quiz' ? quizzes.find((q) => q.id === choice.id) ?? null : null;
  const setCards = useSetCards(set);
  const noteCards = useNoteCards(note, sets);
  if (choice?.kind === 'quiz') return quiz ? quizToCards(quiz) : [];
  if (choice?.kind === 'note') return noteCards;
  if (choice?.kind === 'set') return setCards;
  return [];
}

function useSetCards(set: RecentQuiz | null): ModeCard[] | null {
  const [cards, setCards] = useState<ModeCard[] | null>(null);
  const sourceMarkdown = set?.sourceMarkdown ?? null;
  const setId = set?.id ?? null;
  useEffect(() => {
    if (!set || !sourceMarkdown || !setId) {
      setCards([]);
      return;
    }
    let cancelled = false;
    setCards(null);
    fetchCards({ sourceMarkdown, edits: loadProgress(setId).edits })
      .then((result) => {
        if (!cancelled) setCards(result.cards.map((card) => ({ id: card.id, term: card.term, definition: card.definition })));
      })
      .catch(() => {
        if (!cancelled) setCards([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setId, sourceMarkdown]);
  return cards;
}

function useNoteCards(note: Note | null, sets: readonly RecentQuiz[]): ModeCard[] | null {
  // The note's set, by its current or pre-#276 id. A link to a set that was
  // since deleted counts as no link: the note's own text decides readiness.
  const linked = note?.setId ? sets.find((s) => s.id === note.setId || s.legacyId === note.setId) ?? null : null;
  const linkedCards = useSetCards(linked);
  const [ownCards, setOwnCards] = useState<ModeCard[] | null>(null);
  const markdown = note ? noteMarkdown(note) : '';
  const noteId = note?.id ?? null;
  useEffect(() => {
    if (!note || linked || !markdown.trim()) {
      setOwnCards([]);
      return;
    }
    let cancelled = false;
    setOwnCards(null);
    fetchCards({ sourceMarkdown: markdown })
      .then((result) => {
        if (!cancelled) setOwnCards(result.cards.map((card) => ({ id: card.id, term: card.term, definition: card.definition })));
      })
      .catch(() => {
        if (!cancelled) setOwnCards([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, markdown, Boolean(linked)]);
  if (!note) return [];
  if (linked) return linkedCards;
  return ownCards;
}

/** Readiness read once, on first use: a Study menu in a list asks only when it is opened. */
export function shortfallFrom(cardsOf: () => ModeCard[]): (mode: StudyModeId) => string | null {
  let cards: ModeCard[] | null = null;
  return (mode) => modeShortfall(mode, (cards ??= cardsOf()));
}

type StripProps = {
  /** Heading over the row, e.g. "Study this note". */
  title: string;
  /** Accessible names for the two controls, e.g. "this quiz as flashcards". */
  subject: string;
  note?: string;
  onOpen: (mode: StudyModeId) => void;
  shortfallOf?: (mode: StudyModeId) => string | null;
  /** Buttons that belong with studying (make or open the set), at the end of the heading. */
  actions?: ReactNode;
};

/** The way into studying on a note, quiz or presentation: five modes in view, the nine games one tap away. */
export function StudyStrip({ title, subject, note, onOpen, shortfallOf, actions }: StripProps) {
  return (
    <div className="study-strip">
      <div className="study-strip-head">
        <h2 className="study-strip-title">{title}</h2>
        {note && <span className="meta">{note}</span>}
        {actions && <span className="study-strip-actions">{actions}</span>}
      </div>
      <div className="study-strip-row">
        <ModeChips modes={STUDY_MODE_IDS} label={`Study ${subject}`} shortfallOf={shortfallOf} onOpen={onOpen} />
        <StudyMenu gamesOnly label={`Play ${subject}`} shortfallOf={shortfallOf} onOpen={onOpen} className="study-chip" />
      </div>
    </div>
  );
}

import { useState } from 'react';
import { calendarDaysAgo } from '../activity';
import { MODE_COLOR, modeLabel } from '../modeInfo';
import { GAME_MODE_IDS, type StudyModeId } from '../modes';
import { playedBefore, type PlayedItem } from '../played';
import type { Quiz } from '../quizzes';
import type { RecentQuiz } from '../recent';
import { loadProgress } from '../studyStore';
import NavIcon from './NavIcon';
import '../styles/rows.css';

type Props = {
  sets: readonly RecentQuiz[];
  quizzes: readonly Quiz[];
  onPlay: (setId: string, mode: StudyModeId) => void;
  onOpenQuiz?: (quizId: string) => void;
};

const FEW = 5;
const MANY = 30;

function dayName(at: number): string {
  const ago = calendarDaysAgo(at);
  if (ago <= 0) return 'Today';
  return ago === 1 ? 'Yesterday' : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const againLabel = (mode: PlayedItem['mode']) => (mode === 'quiz' || mode === 'test' ? 'Take again' : GAME_MODE_IDS.includes(mode) ? 'Play again' : 'Study again');

/** The games, study modes and quizzes done before, newest first; pressing one opens it again. Nothing until there is one. */
export default function RecentlyPlayed({ sets, quizzes, onPlay, onOpenQuiz }: Props) {
  const [all, setAll] = useState(false);
  const played = playedBefore(sets, onOpenQuiz ? quizzes : [], loadProgress).slice(0, MANY);
  if (!played.length) return null;
  return (
    <section className="played" aria-labelledby="played-heading">
      <div className="played-head">
        <h2 id="played-heading" className="study-strip-title">
          Recently played
        </h2>
        {played.length > FEW && (
          <button type="button" className="btn btn-link" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
      <ul className="item-list">
        {(all ? played : played.slice(0, FEW)).map(({ mode, id, title, result, at }) => (
          <li key={`${mode}-${id}`} className="item-row">
            <button type="button" className="lead item-lead" onClick={() => (mode === 'quiz' ? onOpenQuiz?.(id) : onPlay(id, mode))}>
              <span className={`item-icon ${mode === 'quiz' ? 'c-mint' : MODE_COLOR[mode]}`} aria-hidden="true">
                <NavIcon name={mode === 'quiz' ? 'test' : mode} />
              </span>
              <span className="item-text">
                <span className="lead-title">{mode === 'quiz' ? 'Quiz' : modeLabel(mode)}</span>
                <span className="lead-meta">{[title, result, dayName(at)].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="lead-go" aria-hidden="true">
                {againLabel(mode)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

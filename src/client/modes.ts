/**
 * Every study mode a set has. The route parser, the AI's open_screen tool and
 * tappable choices all accept exactly these, so a new mode is added here once.
 */
export const SET_MODE_IDS = [
  'blanks',
  'flashcards',
  'learn',
  'test',
  'recall',
  'match',
  'crossword',
  'truefalse',
  'assemble',
  'sort'
] as const;

export type StudyModeId = (typeof SET_MODE_IDS)[number];

/** The five ways to study a set; the rest are games. */
export const STUDY_MODE_IDS: readonly StudyModeId[] = ['blanks', 'flashcards', 'learn', 'test', 'recall'];
/**
 * The games, sorted by what the learner does in them. The Study page, the set
 * page and every Study menu list them in this order. (Arcade, Blocks, Bond Lab
 * and Helix were retired: each was a theme over a quiz the modes above already
 * give; their old addresses open the set's home.)
 */
export const GAME_GROUPS: ReadonlyArray<{ id: string; title: string; about: string; modes: readonly StudyModeId[] }> = [
  { id: 'pairs', title: 'Match pairs', about: 'Put each term where it belongs.', modes: ['match', 'truefalse', 'sort'] },
  { id: 'build', title: 'Spell it out', about: 'Produce the term yourself.', modes: ['crossword', 'assemble'] }
];
export const GAME_MODE_IDS: readonly StudyModeId[] = GAME_GROUPS.flatMap((group) => group.modes);

/**
 * Games whose best score is kept in SetProgress.gameBest, where a bigger
 * score wins. (Match keeps fastest times.)
 */
export const SCORED_GAMES = ['crossword', 'truefalse', 'assemble', 'sort'] as const;
export type ScoredGameId = (typeof SCORED_GAMES)[number];

export const isScoredGame = (id: string): id is ScoredGameId => (SCORED_GAMES as readonly string[]).includes(id);

/** A game time kept in tenths of a second, as learners read it ("4.2s"). */
export const formatTenths = (tenths: number) => `${(tenths / 10).toFixed(1)}s`;

/** Match's best times, one for each way to play: "best 4.2s · face down 9.1s"; null when never timed. */
export function matchBestLabel(faceUp: number | null | undefined, faceDown: number | null | undefined): string | null {
  const times = [faceUp == null ? null : formatTenths(faceUp), faceDown == null ? null : `face down ${formatTenths(faceDown)}`].filter(Boolean);
  return times.length ? `best ${times.join(' · ')}` : null;
}

/** In-app addresses the AI may open (open_screen) or put on a choice button. '/memory' is Match with its tiles face down. */
export const IN_APP_HREF = new RegExp(
  `^#\\/(?:library|study|games|notes|sets(?:\\/[a-z0-9]{1,40})?|quizzes|presentations|review|dashboard|ask|create|settings(?:\\/(?:general|study|data|ai|about))?|folder\\/[a-z0-9]{1,40}|note\\/[a-z0-9]{1,40}|quiz\\/[a-z0-9]{1,40}|deck\\/[a-z0-9]{1,40}|set\\/[0-9a-z]{1,40}(?:\\/(?:${SET_MODE_IDS.join('|')}|memory))?)?$`
);

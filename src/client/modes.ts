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
  'memory',
  'arcade',
  'blocks',
  'bonds',
  'crossword',
  'helix',
  'truefalse',
  'assemble'
] as const;

export type StudyModeId = (typeof SET_MODE_IDS)[number];

/**
 * Games whose best score is kept in SetProgress.gameBest, where a bigger
 * score wins. (Match and Memory keep fastest times; Arcade and Blocks have
 * their own older fields.)
 */
export const SCORED_GAMES = ['bonds', 'crossword', 'helix', 'truefalse', 'assemble'] as const;
export type ScoredGameId = (typeof SCORED_GAMES)[number];

export const isScoredGame = (id: string): id is ScoredGameId => (SCORED_GAMES as readonly string[]).includes(id);

/** In-app addresses the AI may open (open_screen) or put on a choice button. */
export const IN_APP_HREF = new RegExp(
  `^#\\/(?:library|review|dashboard|ask|create|settings(?:\\/(?:general|study|data|ai|about))?|folder\\/[a-z0-9]{1,40}|note\\/[a-z0-9]{1,40}|quiz\\/[a-z0-9]{1,40}|deck\\/[a-z0-9]{1,40}|set\\/[0-9a-z]{1,40}(?:\\/(?:${SET_MODE_IDS.join('|')}))?)?$`
);

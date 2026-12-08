export const ALGORITHM_VERSION = 'blanklearn-cloze-v35';
export const PLACEHOLDER_PATTERN = /⟦BL(\d{6})⟧/g;
export const MAX_SOURCE_BYTES = 100 * 1024;
/** Upper bound on extracted candidates for one generation request. */
export const MAX_CANDIDATES = 120_000;
/** Upper bound on selected blanks for one generation request. */
export const MAX_BLANKS_PER_GENERATION = 4_000;
/** Upper bound on include/exclude selectors accepted from one request. */
export const MAX_OVERRIDES_PER_LIST = 1_000;

/**
 * Pure logic for Sort: which groups a set's terms fall into, and the boards a
 * round deals. A group is a heading in the learner's own notes and the terms
 * defined under it, or a topic given to the cards, so nothing is guessed. Free of React and clocks, so tests
 * pass a seeded `random`.
 */
import type { CardKind } from '../core/card-model';
import { noteHeadings } from '../core/headings';
import { foldCardKey } from './foldKey';

/** What Sort reads of a card. `line` is where it stands in the notes; one the learner added has none (0). */
export type SortCard = { id?: string; term: string; definition: string; line?: number; kind?: CardKind; topic?: string };
export type SortGroup<T extends SortCard = SortCard> = { title: string; cards: T[] };
/** One board: its groups, and the terms to put in them, shuffled. `group` is where a term belongs. */
export type SortBoard<T extends SortCard = SortCard> = { titles: string[]; tiles: Array<{ card: T; group: number }> };

export const SORT_MIN_GROUPS = 2;
/** Fewest terms a heading needs before it is a group. */
export const SORT_MIN_IN_GROUP = 2;
/** Why some notes cannot be sorted. */
export const SORT_NEEDS = `Sort needs notes with ${SORT_MIN_GROUPS} topic headings and ${SORT_MIN_IN_GROUP} or more terms under each`;
/** Most groups on one board. */
export const SORT_MAX_GROUPS = 4;
/** Terms on a full board; a last board of one or two more joins it instead. */
export const SORT_BOARD = 8;
const SORT_BOARD_MAX = 10;
/** A longer term is a sentence, not something to put in a group. */
const MAX_TERM = 80;

const PAGE_WORD = `(?:${[
  'terms?', 'terminology', 'words?', 'vocab(?:ulary)?', 'glossary', 'definitions?', 'concepts?', 'ideas?', 'points?', 'facts?', 'takeaways?', 'information', 'info', 'details?',
  'overview', 'intro(?:duction)?', 'background', 'basics', 'fundamentals', 'summary', 'recap', 'conclusions?', 'review', 'notes?', 'examples?', 'questions?', 'problems?', 'exercises?',
  'objectives?', 'goals?', 'outline', 'contents', 'table of contents', 'references?', 'sources?', 'reading', 'resources?', 'links', 'other', 'misc(?:ellaneous)?', 'appendix'
].join('|')})`;
/** Headings that name a part of the page ("Key terms", "Summary"), not what its terms have in common. */
const PAGE_PART = new RegExp(
  `^(?:(?:the|my|other|more|some|important|main|quick|final|further|additional|key|core|basic|useful|new|extra|general|class|lecture|study|learning|practice|untitled) )*${PAGE_WORD}(?: and (?:key )?${PAGE_WORD})?(?: (?:to know|list|section))?$`
);
/** "Chapter 3", "Week 2", "Part IV", "2.1": a place in a course. One with a name after it ("Chapter 3: Cells") counts. */
const NUMBERED = /^(?:(?:chapter|ch|part|section|unit|week|lecture|lesson|day|module|topic|class|session|page|slide|step|no) )?(?:[\d ]+|x{0,3}(?:ix|iv|v?i{1,3}|v|x)|[a-z])$/;

/** A cloze card's "term" is any word taken out of a sentence. */
const sortable = (card: SortCard): boolean => card.kind !== 'cloze' && foldCardKey(card.term) !== '' && card.term.length <= MAX_TERM;

const namesAGroup = (title: string): boolean => {
  const key = foldCardKey(title);
  return key !== '' && !PAGE_PART.test(key.replace(/^[\d ]+ /, '')) && !NUMBERED.test(key);
};

/** Whether the notes could have groups at all: two headings of one level that name something. Quick enough to ask of a list. */
export function mayHaveGroups(notes: string): boolean {
  const levels = noteHeadings(notes.split(/\r?\n/)).headings.filter((h) => namesAGroup(h.title)).map((h) => h.level);
  return levels.some((level, i) => levels.indexOf(level) !== i);
}

/**
 * The groups this set sorts into, or none when fewer than two hold two terms
 * each. They are the headings the terms stand under, compared with others of
 * their level, or the topics given to the cards: whichever places the most
 * terms (headings when they tie, the outer ones first). A term that stands
 * under two groups belongs to neither.
 */
export function sortGroups<T extends SortCard>(cards: readonly T[], notes: string | null | undefined): Array<SortGroup<T>> {
  const usable = cards.filter(sortable);
  let best: Array<SortGroup<T>> = [];
  let placed = 0;
  const consider = (titleOf: (card: T) => string | undefined) => {
    const groups = new Map<string, SortGroup<T>>();
    /** Each term's group, or null once it has turned up in two. */
    const home = new Map<string, string | null>();
    for (const card of usable) {
      const title = titleOf(card);
      if (!title) continue;
      const key = foldCardKey(title);
      const term = foldCardKey(card.term);
      // The group's own name would give the term away.
      if (term === key) continue;
      const seen = home.get(term);
      if (seen !== undefined) {
        if (seen !== key) home.set(term, null);
        continue;
      }
      home.set(term, key);
      const group = groups.get(key) ?? { title, cards: [] };
      group.cards.push(card);
      groups.set(key, group);
    }
    const found = [...groups.values()]
      .map((group) => ({ ...group, cards: group.cards.filter((card) => home.get(foldCardKey(card.term)) !== null) }))
      .filter((group) => group.cards.length >= SORT_MIN_IN_GROUP);
    const total = found.reduce((n, group) => n + group.cards.length, 0);
    if (found.length >= SORT_MIN_GROUPS && total > placed) {
      best = found;
      placed = total;
    }
  };
  const { headings } = noteHeadings((notes ?? '').split(/\r?\n/));
  for (const level of [...new Set(headings.map((h) => h.level))].sort()) {
    const outer = headings.filter((h) => h.level <= level);
    consider((card) => {
      const above = card.line ? outer.filter((h) => h.line <= card.line!).at(-1) : undefined;
      return above?.level === level && namesAGroup(above.title) ? above.title : undefined;
    });
  }
  consider((card) => card.topic);
  return best;
}

/** The cards a topic can be given to, one for each term. */
export function topicCards<T extends SortCard>(cards: readonly T[]): T[] {
  const seen = new Set<string>();
  return cards.filter((card) => sortable(card) && !seen.has(foldCardKey(card.term)) && seen.add(foldCardKey(card.term)));
}

/** Why a saved set cannot be given topics to sort by, or null when it can. */
export function topicShortfall(cards: readonly SortCard[]): string | null {
  const need = SORT_MIN_GROUPS * SORT_MIN_IN_GROUP;
  const usable = topicCards(cards).length;
  return usable >= need ? null : `Sort needs ${need} cards with different terms; this set has ${usable}`;
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Deal up to `size` terms onto boards of two to four groups. Each board takes
 * the groups with the most terms left and deals from them in turn, so none
 * fills up while another waits.
 */
export function buildSortRound<T extends SortCard>(groups: ReadonlyArray<SortGroup<T>>, size: number, random: () => number): Array<SortBoard<T>> {
  const piles = shuffle(groups, random).map((group) => ({ title: group.title, cards: shuffle(group.cards, random) }));
  const boards: Array<SortBoard<T>> = [];
  let left = size;
  while (left >= SORT_MIN_GROUPS) {
    const open = piles.filter((pile) => pile.cards.length).sort((a, b) => b.cards.length - a.cards.length).slice(0, SORT_MAX_GROUPS);
    if (open.length < SORT_MIN_GROUPS) break;
    const waiting = Math.min(left, open.reduce((n, pile) => n + pile.cards.length, 0));
    const room = waiting <= SORT_BOARD_MAX ? waiting : SORT_BOARD;
    const tiles: SortBoard<T>['tiles'] = [];
    for (let at = 0; tiles.length < room; at = (at + 1) % open.length) {
      const card = open[at]!.cards.pop();
      if (card) tiles.push({ card, group: at });
    }
    boards.push({ titles: open.map((pile) => pile.title), tiles: shuffle(tiles, random) });
    left -= tiles.length;
  }
  return boards;
}

/** How many terms a round of this size deals: the start screen's count. */
export const sortRoundLength = (groups: readonly SortGroup[], size: number): number =>
  buildSortRound(groups, size, () => 0).reduce((n, board) => n + board.tiles.length, 0);

/** Wrong tries before a term is shown its group. Between two groups the second try is no try. */
export const sortTries = (groups: number): number => (groups > 2 ? 2 : 1);
/** Points for a term placed after this many wrong tries. */
export const sortPoints = (wrong: number): number => (wrong === 0 ? 100 : 50);

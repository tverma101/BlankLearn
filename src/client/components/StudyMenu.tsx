import { GAME_GROUPS, STUDY_MODE_IDS, type StudyModeId } from '../modes';
import PopMenu, { type MenuGroup, type MenuItem } from './PopMenu';
import { MODE_COLOR, modeLabel } from '../modeInfo';

/**
 * Every way to study one item, in one menu: the five study modes, then the
 * nine games sorted by what you do in them. A mode the item cannot run yet
 * stays listed with the reason. Free of game rules (Home loads it), so
 * callers pass shortfallOf.
 */
type Props = {
  /** Accessible name, e.g. "Study Rivers". */
  label: string;
  onOpen: (mode: StudyModeId) => void;
  shortfallOf?: (mode: StudyModeId) => string | null;
  /** Only the games, for screens that already show the five study modes. */
  gamesOnly?: boolean;
  className?: string;
};

/** "Match needs 2 pairs with different terms…; this set has 1" as the few words a menu row has room for. */
export function shortReason(reason: string): string {
  const need = /needs (?:notes with )?(\d+) (?:different |topic )?(pairs|cards|terms|headings)/.exec(reason);
  return need ? `Needs ${need[1]} ${need[2]}` : reason.endsWith('…') ? reason : 'Not ready yet';
}

export default function StudyMenu({ label, onOpen, shortfallOf, gamesOnly, className }: Props) {
  const item = (id: StudyModeId): MenuItem => {
    const unavailable = shortfallOf?.(id) ?? null;
    return { id, label: modeLabel(id), icon: id, color: MODE_COLOR[id], unavailable, hint: unavailable ? shortReason(unavailable) : undefined, run: () => onOpen(id) };
  };
  const groups = (): MenuGroup[] => [
    ...(gamesOnly ? [] : [{ id: 'study', title: 'Study', items: STUDY_MODE_IDS.map(item) }]),
    ...GAME_GROUPS.map((group) => ({ id: group.id, title: gamesOnly ? group.title : `Games: ${group.title.toLowerCase()}`, items: group.modes.map(item) }))
  ];
  return (
    <PopMenu label={label} groups={groups} className={className} menuClass={gamesOnly ? 'is-games' : 'is-study'}>
      {gamesOnly ? 'Games' : 'Study'}
      <span className="pop-caret" aria-hidden="true" />
    </PopMenu>
  );
}

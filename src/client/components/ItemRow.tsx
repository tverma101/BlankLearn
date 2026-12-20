import type { ReactNode } from 'react';
import NavIcon, { type IconName } from './NavIcon';
import PhotoThumb from './PhotoThumb';
import '../styles/rows.css';

/** What a learner can keep. Each kind has one icon and one colour, the same on every screen. */
export type ItemKind = 'note' | 'set' | 'quiz' | 'deck';
export const KIND_ICON: Record<ItemKind, IconName> = { note: 'note', set: 'flashcards', quiz: 'test', deck: 'slides' };
export const KIND_COLOR: Record<ItemKind, string> = { note: 'c-amber', set: 'c-cobalt', quiz: 'c-mint', deck: 'c-violet' };

type Props = {
  kind: ItemKind;
  title: string;
  meta: string;
  /** The main action's word: Open, Take quiz, Present. */
  go: string;
  onOpen: () => void;
  /** A photo or scan shows its picture in place of the icon: its stored media id. */
  photo?: string | null;
  /** Sits before the action word, such as a progress ring. */
  extra?: ReactNode;
};

/** The part of a list row that opens the item: icon, title over its details, then the action. */
export default function ItemLead({ kind, title, meta, go, onOpen, photo, extra }: Props) {
  return (
    <button type="button" className="lead item-lead" onClick={onOpen}>
      <span className={`item-icon ${KIND_COLOR[kind]}`} aria-hidden="true">
        {photo ? <PhotoThumb id={photo} /> : <NavIcon name={KIND_ICON[kind]} />}
      </span>
      <span className="item-text">
        <span className="lead-title">{title}</span>
        <span className="lead-meta">{meta}</span>
      </span>
      {extra}
      <span className="lead-go" aria-hidden="true">
        {go}
      </span>
    </button>
  );
}

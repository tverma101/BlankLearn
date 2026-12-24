import { notePreview } from '../notes';
import { plainWords } from '../setPeek';
import Squares from './Squares';
import '../styles/home.css';

/** A bold term near the top of the notes: cheap enough to look for in a whole library, unlike reading every set's cards. */
function firstTerm(markdown: string): string | null {
  for (const [, bold] of markdown.slice(0, 4000).matchAll(/\*\*([^*\n]{1,60})\*\*/g)) {
    const term = plainWords(bold!.replace(/:\s*$/, ''));
    if (term) return term;
  }
  return null;
}

type Props = { title: string; meta: string; /** A set's notes; a quiz has none. */ markdown?: string; known?: number; cards?: number | null; onOpen: (picture: Element | null) => void };

/** A set or quiz as Home draws it: a picture of what is in it, its name and how far it has come. */
export default function SetTile({ title, meta, markdown, known = 0, cards, onOpen }: Props) {
  const term = markdown === undefined ? null : firstTerm(markdown);
  return (
    <button type="button" className={`home-tile ${markdown === undefined ? 'c-mint' : 'c-cobalt'}`} onClick={(event) => onOpen(event.currentTarget.querySelector('.home-art'))}>
      <span className="home-art" aria-hidden="true">
        {markdown === undefined ? (
          ['A', 'B', 'C'].map((letter) => (
            <span key={letter} className="home-paper is-letter">
              {letter}
            </span>
          ))
        ) : (
          <span className={`home-paper ${term ? 'is-term' : 'is-text'}`}>{term ?? notePreview({ body: markdown.replace(/^\s*#[^\n]*\n/, '') })}</span>
        )}
      </span>
      <span className="home-tile-title">{title}</span>
      <span className="home-tile-meta">{meta}</span>
      {cards ? <Squares done={Math.min(known, cards)} total={cards} /> : null}
    </button>
  );
}

import { useId, type ReactNode } from 'react';
import '../styles/tiles.css';

/** A small picture of what a choice does, drawn with the tile pictures' classes (tiles.css). */
export const pic = (children: ReactNode) => (
  <svg className="quiz-option-pic" viewBox="0 0 120 54" aria-hidden="true" focusable="false">
    {children}
  </svg>
);
export const word = (x: number, y: number, text: string, size: number) => (
  <text x={x} y={y} fontSize={size} className="mp-text mp-mid">
    {text}
  </text>
);

type Option = { on: boolean; pick: () => void; title: string; hint: string; picture: ReactNode };

/** One question with two answers, each shown as a picture of what it does. The chosen one takes the page's colour. */
export default function OptionPair({ legend, options }: { legend: string; options: readonly Option[] }) {
  const id = useId();
  return (
    <fieldset className="quiz-options">
      <legend>{legend}</legend>
      <div className="quiz-option-row">
        {options.map((o, i) => (
          <label key={o.title} className={`quiz-option${o.on ? ' is-on' : ''}`}>
            <input type="radio" name={id} className="quiz-option-input" checked={o.on} onChange={o.pick} aria-labelledby={`${id}-t${i}`} aria-describedby={`${id}-h${i}`} />
            {o.picture}
            <span className="quiz-option-text">
              <span className="quiz-option-title" id={`${id}-t${i}`}>
                {o.title}
              </span>
              <span className="quiz-option-hint" id={`${id}-h${i}`}>
                {o.hint}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

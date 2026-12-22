import { CLOZE_GAP } from '../core/facts';

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether a card's sentence from the notes adds anything to its prompt and answer, both of which are already on the screen. */
export function saysMore(context: string, prompt: string, answer: string): boolean {
  const said = letters(context);
  const gap = prompt.includes(CLOZE_GAP);
  return !(gap ? [prompt.replace(CLOZE_GAP, () => answer)] : [answer + prompt, prompt + answer, prompt, answer]).some((shown) => letters(shown) === said);
}

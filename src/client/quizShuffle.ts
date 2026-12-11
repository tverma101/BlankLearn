/** Seeded multiple-choice shuffling shared by quiz sittings and spaced review. */

/** A small seeded shuffle: the same seed always deals the same sitting. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffledIndices(count: number, rand: () => number): number[] {
  const list = [...Array(count).keys()];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [list[i], list[j]] = [list[j] as number, list[i] as number];
  }
  return list;
}

/** "All of the above" belongs last, and "Both A and B" only makes sense unshuffled. */
const LAST = /^(?:all|none|both|neither|some|any) of (?:the|these|those)(?: \w+)?(?: above| choices| options| answers)?\W*$|^(?:all|none|both|neither) (?:of )?(?:the )?above\W*$/i;
const BY_LETTER = /^(?:(?:both|only|either|neither) )?\(?[a-f]\)?(?:, \(?[a-f]\)?)*,? (?:and|or|nor|&) \(?[a-f]\)?(?: only)?\W*$/i;

/** Displayed position -> original choice index, for one question in one sitting. */
export function permFor(seed: number, questionIndex: number, question: { choices: string[] }): number[] {
  const { choices } = question;
  const order = shuffledIndices(choices.length, rng((seed + questionIndex * 1_000_003) >>> 0));
  if (choices.some((c) => BY_LETTER.test(c.trim()))) return [...choices.keys()];
  const last = (i: number) => LAST.test((choices[i] as string).trim());
  return [...order.filter((i) => !last(i)), ...order.filter(last)];
}

/** Displayed position of the right choice for one question in one sitting. */
export function correctPos(question: { choices: string[]; answer: number }, questionIndex: number, seed: number): number {
  return permFor(seed, questionIndex, question).indexOf(question.answer);
}

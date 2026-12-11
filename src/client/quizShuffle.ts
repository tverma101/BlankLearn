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

/** Displayed position -> original choice index, for one question in one sitting. */
export function permFor(seed: number, questionIndex: number, choiceCount: number): number[] {
  return shuffledIndices(choiceCount, rng((seed + questionIndex * 1_000_003) >>> 0));
}

/** Displayed position of the right choice for one question in one sitting. */
export function correctPos(question: { choices: string[]; answer: number }, questionIndex: number, seed: number): number {
  return permFor(seed, questionIndex, question.choices.length).indexOf(question.answer);
}

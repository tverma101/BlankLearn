/**
 * What a quiz is about, from the words in it: only used to choose what stands
 * on the horizon of its result page. A wrong picture is worse than none, so
 * null is the answer whenever the words are few or point to two subjects.
 */

export type SceneTopic = 'biology' | 'chemistry' | 'space' | 'history' | 'geography' | 'maths' | 'books' | 'computing';

/** Words that say the subject by themselves. One that two subjects share (cell, element, root, table, energy) is left out. */
const WORDS: Record<SceneTopic, string> = {
  biology:
    'biology botany zoology plant leaf flower photosynthesis chlorophyll chloroplast mitochondria mitochondrion organelle ribosome nucleus dna rna gene genetic chromosome enzyme protein bacteria virus species evolution organism tissue organ blood heart lung kidney neuron hormone mitosis meiosis ecosystem habitat predator mammal insect fungus pollen antibody',
  chemistry:
    'chemistry chemical acid alkali ph litmus molecule molecular ion ionic covalent atom atomic electron proton isotope periodic compound oxidation reduction redox catalyst solvent solute solution titration mole molar reaction reactant hydrogen sodium chloride chlorine carbon nitrogen polymer alkane alkene ester electrolysis precipitate',
  space:
    'astronomy space planet star galaxy orbit solar sun moon mercury venus mars jupiter saturn uranus neptune pluto asteroid comet meteor nebula supernova telescope astronaut rocket satellite spacecraft cosmic universe eclipse lunar constellation nasa apollo',
  history:
    'history historical ancient empire emperor king queen war revolution treaty dynasty civilization medieval roman rome greek greece athens sparta egypt pharaoh colony colonial independence parliament president constitution slavery crusade renaissance reformation feudal archaeology monarchy napoleon century',
  geography:
    'geography volcano volcanic magma lava earthquake tectonic plate river mountain ocean continent climate desert glacier erosion delta latitude longitude equator island peninsula capital country population rainforest monsoon coast valley map border atlantic pacific',
  maths:
    'maths math mathematics algebra geometry calculus equation triangle circle polygon angle cube sphere icosahedron integer fraction decimal prime derivative integral theorem matrix vector polynomial quadratic probability logarithm exponent hypotenuse perimeter radius diameter sine cosine tangent multiply divisor',
  books:
    'literature novel poem poetry poet author narrator character plot metaphor simile stanza rhyme sonnet shakespeare hamlet macbeth tragedy comedy playwright fiction protagonist antagonist chapter verse imagery symbolism prose alliteration irony',
  computing:
    'computer computing programming algorithm software hardware cpu ram processor memory byte binary code coding compiler variable function loop array string boolean database sql server network internet browser python java javascript html css linux recursion pointer class inheritance polymorphism encapsulation'
};

/** Too common in every subject to count on their own; they only back up a clearer word. */
const WEAK = new Set('plate capital country map space star sun moon century king queen war character plot class function memory solution circle angle code network string loop variable reaction carbon nitrogen hydrogen heart organ plant flower chapter'.split(' '));

const TOPIC_OF = new Map<string, SceneTopic[]>();
for (const [topic, words] of Object.entries(WORDS) as Array<[SceneTopic, string]>) {
  for (const word of words.split(' ')) TOPIC_OF.set(word, [...(TOPIC_OF.get(word) ?? []), topic]);
}

/** The ways a plural may be written in the list: volcanoes → volcano, galaxies → galaxy, acids → acid. */
function* forms(word: string): Generator<string> {
  yield word;
  if (word.endsWith('ies')) yield `${word.slice(0, -3)}y`;
  if (word.endsWith('es')) yield word.slice(0, -2);
  if (word.endsWith('s')) yield word.slice(0, -1);
}

/** Every different word counts once, and one in the title three times. One word alone is never enough. */
export function sceneTopicOf(title: string, texts: readonly string[]): SceneTopic | null {
  const scores = new Map<SceneTopic, number>();
  const words = new Map<SceneTopic, number>();
  const seen = new Set<string>();
  const count = (text: string, times: number) => {
    for (const raw of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
      const word = [...forms(raw)].find((form) => TOPIC_OF.has(form));
      if (!word || seen.has(word)) continue;
      seen.add(word);
      for (const topic of TOPIC_OF.get(word)!) {
        scores.set(topic, (scores.get(topic) ?? 0) + (WEAK.has(word) ? 0.5 : 1) * times);
        words.set(topic, (words.get(topic) ?? 0) + 1);
      }
    }
  };
  count(title, 3);
  for (const text of texts) count(text, 1);
  const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
  return first && first[1] >= 3 && words.get(first[0])! > 1 && first[1] >= 1.5 * (second?.[1] ?? 0) ? first[0] : null;
}

/**
 * Shows a card without the sentence that was glued to its definition.
 *
 * `sentencesOf` starts a new sentence only at an upper-case letter, so
 * "Osmosis is the movement of water. 2 ATP molecules are used." makes one card
 * holding both. Splitting there would give the card a new id and drop the
 * learner's history, so the card stays as it is and only its shown text ends
 * earlier. The full text stays in `fullDefinition` for every check that compares
 * cards. When in doubt, nothing is cut.
 */

import { cardStatesItsAnswer, type CardEdits, type StudyCard } from './card-model.js';
import { asksQuestion, plain } from './card-text.js';
import { sentencesOf } from './card-units.js';
import { normalizeAnswer } from './normalize.js';

/** Lower-case abbreviations of four letters or more; shorter words are never taken for a sentence end. */
const ABBREVIATIONS = new Set(
  (
    'abbr accel addn adjs advs amend anal anat annot anon append appl appr approx appt arch archit arith arts assn assoc asst ' +
    'atmos attn auth auto avdp aver bibl biol bldg brig capt cent cert chap chaps chem circ circum class coef coeff cogn coll colloq comm comp compar conc ' +
    'concl cond conf conj conn const constr cont contd contr coord corp corr cosec cosh cotan coth crim crit deriv defn defs dept descr devel ' +
    'diag diam dict diff dims dist distr divs edit educ elec elem elev engr eqns equiv espec esps estd etym exam exec exer exper expt ' +
    'expts fasc feat figs fill foll freq func geog geol geom govt gram grad hist horiz hosp hypoth ibid idem illus illust imag incl ' +
    'indef indic infin init inst instr intl interj introd intro intr intrans invol irreg isol ital jour juris kilo lang lect lects ' +
    'lemm lett ling lith logs long maint masc math maths maxi meas mech meds memb metab meth micro mill mins misc mist mods molec mult ' +
    'myth narr natl nebul neut nomin norm nums obit observ occas oper oppo opps orig oxid pags paras para paren parens part partic pass perf perh ' +
    'perm pers pert phar phil phon phot phys phys plur poet polit poss posn posth prec pred pref prefs prelim prep prepr pres prev ' +
    'prin prob probs proc prod prof pron prop props prot prov pseud psych publ publs punct quad qual quant ques quot quots recd ' +
    'recip recon refl refs regd regs repr reps rept reqd resp respir rhet rpts satd sched scil sect sects secs semi sept seqq seqs ' +
    'sess sing sinh soln solns spec specif stat stats stds struct subj subst suff supp suppl symp synon syst tabl tabs tanh tech ' +
    'technol temp temps theol theor theoret therm thms topol trad trans transl treas trib trig trop typog ult ults univ unkn usu util vars vers ' +
    'verss vert viii vocab voll vols volt whsl writ xiii xvii xviii yrbk zool'
  ).split(' '),
);

/** A whole sentence that starts with a number: "2 ATP molecules are …", "1929 was …". */
const NUMBER_SENTENCE_RE =
  /^\d[\d,.]*%?(?:\s+(?!(?:that|which|who|whose|whom|where|when|while|if|as|than|or|and|but|to|in|of|on|at|by|for|from|with)\b)[\p{L}][\p{L}'’-]*){0,3}\s+(?:is|are|was|were|has|have|had|can|could|may|might|will|would|must|should|do|does|did)\s+\S/u;

/** Marks still open once every closed pair is taken out. */
function hasOpenMark(text: string): boolean {
  let rest = text;
  for (let pass = 0; pass < 3; pass += 1) {
    rest = rest
      .replace(/(`+)[^`]+\1/g, ' x ')
      .replace(/\$[^$]+\$/g, ' x ')
      .replace(/(\*\*|__|\*|_)(?=\S)[^*_]+(?<=\S)\1/g, ' x ')
      .replace(/\([^()[\]{}]*\)|\[[^()[\]{}]*\]|\{[^()[\]{}]*\}/g, ' x ')
      .replace(/“[^“”]*”|"[^"]*"/g, ' x ');
  }
  return /[*_`$~()[\]{}"“”„«»‹›<>\\&|]|(?:^|\s)['‘‚]/u.test(rest);
}

/** Where the card's own sentence ends inside `context`, or -1 to leave the card alone. */
function ownSentenceEnd(context: string, from: number): number {
  for (const match of context.matchAll(/\s(\p{Ll}{4,})\.\s+(?=\d)/gu)) {
    const stop = match.index + match[0].trimEnd().length - 1;
    if (stop <= from) continue;
    const tail = context.slice(match.index + match[0].length);
    if (ABBREVIATIONS.has(match[1] as string) || !NUMBER_SENTENCE_RE.test(tail)) return -1;
    return hasOpenMark(context.slice(0, stop)) ? -1 : stop;
  }
  return -1;
}

/** The shown text of one card without its glued sentence, or null. */
function shortText(card: StudyCard): Pick<StudyCard, 'definition' | 'context'> | null {
  if (card.kind !== 'definition' || card.quiz || asksQuestion(card)) return null;
  const { context, definition } = card;
  if (!/\p{Ll}{4}\.\s+\d/u.test(definition) || !/[.!?]$/.test(context.trim())) return null;
  const from = context.indexOf(definition);
  // `Term: …`, `Term — …` and table rows are the author's own cards and keep their words.
  if (from <= 0 || /[:=|—–]|\s-\s/.test(context.slice(0, from)) || sentencesOf(context).length !== 1) return null;
  const end = ownSentenceEnd(context, from);
  if (end < 0 || end >= from + definition.length) return null;
  const short = context.slice(from, end).trim();
  return short.split(/\s+/).length >= 2 ? { definition: short, context: context.slice(0, end + 1).trim() } : null;
}

/**
 * The set's cards, each shown without a glued sentence where that is safe. Runs
 * last, on the cards the learner's edits already produced, so it never decides
 * which cards a set has. A card the learner edited keeps their words.
 */
export function shortenGluedCards(cards: readonly StudyCard[], edits?: CardEdits): StudyCard[] {
  const key = (text: string) => normalizeAnswer(plain(text));
  let used: Set<string> | null = null;
  return cards.map((card) => {
    const short = edits?.changed && Object.hasOwn(edits.changed, card.id) ? null : shortText(card);
    if (!short) return card;
    used ??= new Set(cards.map((other) => key(other.definition)));
    const next = { ...card, ...short, fullDefinition: card.definition };
    const shortKey = key(short.definition);
    if (!shortKey || used.has(shortKey) || shortKey === key(card.term) || cardStatesItsAnswer(next)) return card;
    used.add(shortKey);
    return next;
  });
}

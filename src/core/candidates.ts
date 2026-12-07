import type { Candidate, CandidateKind, GenerationInput, ProtectedSpan } from './types.js';
import type { CandidateExtraction, ParsedDocument, ParsedTextNode } from './internal.js';
import { resolveDifficulty } from './select.js';

/**
 * Candidate extraction over a parsed document.
 *
 * Every candidate lies wholly inside a single prose text node (atomic math
 * candidates are the sole exception: they coincide with a math protected
 * span and are only eligible when difficulty/options enable math) and never
 * partially overlaps a protected span. Scoring is a transparent additive
 * heuristic: base score per kind plus context bonuses (strong / emphasis /
 * heading / link / table), term bonuses (acronym, capitalised mid-sentence
 * term, repeated term, definition context, long content word). Selection
 * (see select.ts) applies the resolved minimum score.
 */

export const STOPWORDS = new Set(
  (
    'a an the and or but if then else when while although though because since unless until so yet for nor ' +
    'of in on at by to from with without within into onto upon over under above below between through during before after against about around behind beside beyond across behind per via ' +
    'i you he she it we they me him her us them my your his its our their mine yours hers ours theirs ' +
    'is are was were be been being am do does did done have has had having will would shall should can could may might must ' +
    'this that these those there here what which who whom whose when where why how ' +
    'all any both each few more most other some such no nor not only own same than too very just also now as ' +
    'one two first second also often always never sometimes usually really quite rather almost already still even ever just merely simply actually basically literally ' +
    'get gets got make makes made take takes took go goes went gone come comes came see sees saw know knows knew think thinks thought ' +
    'called known defined refers mentioned using used use uses say says said tell tells told ask asks asked ' +
    'let lets etc ie eg vs per via amongst among towards toward upon within without across behind beyond plus except but'
  ).split(/\s+/),
);

const UNITS = new Set(
  (
    'm cm mm km nm µm μm kg g mg µg μg lb lbs oz s ms sec secs second seconds min mins minute minutes h hr hrs hour hours ' +
    'day days week weeks month months year years yr yrs l ml liter liters litre litres mol mols pa n j w hz khz mhz k cal kcal ev atm psi mph kph ' +
    'ft foot feet in inch inches yd yard yards mi mile miles percent cm² cm³ m² m³ mm² km²'
  ).split(/\s+/),
);

const ELEMENTS = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'
  ).split(/\s+/),
);

// Single-element formulas that are plausible with a stoichiometric digit (O2, H2, N2, ...).
const SINGLE_SEGMENT_OK = new Set(['H', 'C', 'N', 'O', 'F', 'P', 'S', 'Cl', 'Br', 'I']);

// Groups: 1 = parenthesised chemistry (Ca(OH)2), 2 = number, 3 = word-ish token.
const TOKEN_RE =
  /((?:[A-Z][a-z]?\d*)+\((?:[A-Z][a-z]?\d*)+\)\d*)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+|\d+\/\d+)|([\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*)/gu;

type TokClass = 'word' | 'number' | 'chemistry' | 'mixed';

type Tok = {
  text: string;
  start: number;
  end: number;
  node: ParsedTextNode;
  idx: number;
  cls: TokClass;
  normalized: string;
  letters: number;
  digits: number;
  sentenceStart: boolean;
  acronym: boolean;
};

type PendingCandidate = Omit<Candidate, 'candidateId' | 'occurrence'>;

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

type ElementSeg = { symbol: string; digits: string };

function parseSegments(token: string): ElementSeg[] | null {
  const segs: ElementSeg[] = [];
  const re = /([A-Z][a-z]?)(\d*)/gy;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(token)) !== null) {
    if (m.index !== pos) return null;
    segs.push({ symbol: m[1] as string, digits: m[2] as string });
    pos = re.lastIndex;
    if (pos >= token.length) break;
  }
  return pos === token.length && segs.length > 0 ? segs : null;
}

function allElements(segs: ElementSeg[] | null): boolean {
  return segs !== null && segs.every((s) => ELEMENTS.has(s.symbol));
}

/**
 * Conservative chemistry check: the token must segment entirely into real
 * element symbols and either carry a stoichiometric digit (H2O, CO2,
 * Fe2(SO4)3) or be a multi-element symbol with a two-letter element (NaCl,
 * HCl). Plain capitalised words and acronyms do not qualify.
 */
function validateChemistry(token: string): boolean {
  const parenAt = token.indexOf('(');
  if (parenAt >= 0) {
    const m = /^((?:[A-Z][a-z]?\d*)+)\(((?:[A-Z][a-z]?\d*)+)\)(\d*)$/.exec(token);
    if (!m) return false;
    return allElements(parseSegments(m[1] as string)) && allElements(parseSegments(m[2] as string));
  }
  const segs = parseSegments(token);
  if (!allElements(segs) || segs === null) return false;
  const hasDigit = /\d/.test(token);
  if (segs.length >= 2) return hasDigit || segs.some((s) => s.symbol.length === 2);
  return hasDigit && SINGLE_SEGMENT_OK.has((segs[0] as ElementSeg).symbol);
}

function isCapitalizedTerm(tok: Tok): boolean {
  return /^\p{Lu}\p{Ll}+$/u.test(tok.text) && !tok.sentenceStart;
}

function eligibleWordTok(tok: Tok): boolean {
  return tok.cls === 'word' && !STOPWORDS.has(tok.normalized) && (tok.letters >= 3 || tok.acronym);
}

function tokenizeNode(node: ParsedTextNode): Tok[] {
  const toks: Tok[] = [];
  const raw = node.text;
  for (const m of raw.matchAll(TOKEN_RE)) {
    const text = m[0];
    if (!text) continue;
    const localStart = m.index ?? 0;
    const letters = countMatches(text, /\p{L}/gu);
    const digits = countMatches(text, /\p{Nd}/gu);
    let cls: TokClass;
    if (m[1] !== undefined) {
      cls = validateChemistry(text) ? 'chemistry' : 'mixed';
    } else if (m[2] !== undefined) {
      cls = 'number';
    } else if (digits === 0) {
      cls = 'word';
    } else {
      cls = validateChemistry(text) ? 'chemistry' : 'mixed';
    }
    const prefix = raw.slice(0, localStart).trimEnd();
    let sentenceStart = false;
    if (prefix === '') {
      sentenceStart = true;
    } else {
      const stripped = prefix.replace(/["'”’)\]]+$/u, '');
      const last = stripped.length > 0 ? (stripped[stripped.length - 1] as string) : '';
      sentenceStart = '.!?;:'.includes(last);
    }
    const bare = text.replace(/['’ʼ-]/gu, '');
    const acronym = cls === 'word' && letters >= 2 && /^\p{Lu}+$/u.test(bare);
    toks.push({
      text,
      start: node.range.start + localStart,
      end: node.range.start + localStart + text.length,
      node,
      idx: toks.length,
      cls,
      normalized: text.toLowerCase(),
      letters,
      digits,
      sentenceStart,
      acronym,
    });
  }
  return toks;
}

function overlapsAny(start: number, end: number, spans: ProtectedSpan[]): boolean {
  return spans.some((s) => start < s.range.end && s.range.start < end);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function contextBonus(node: ParsedTextNode, parsed: ParsedDocument): { bonus: number; reasons: string[] } {
  let bonus = 0;
  const reasons: string[] = [];
  const ctx = node.context;
  if (ctx.inStrong) {
    bonus += 3;
    reasons.push('strong-context');
  }
  if (ctx.inEmphasis) {
    bonus += 2;
    reasons.push('emphasis-context');
  }
  let headingDepth = ctx.headingDepth;
  if (headingDepth === undefined) {
    const block = parsed.blocks.find((b) => b.blockId === node.blockId);
    if (block?.type === 'heading') headingDepth = block.depth ?? 1;
  }
  if (headingDepth !== undefined) {
    bonus += headingDepth <= 1 ? 4 : headingDepth === 2 ? 3 : headingDepth === 3 ? 2 : 1;
    reasons.push('heading-context');
  }
  if (ctx.inLink) {
    bonus += 1;
    reasons.push('link-context');
  }
  if (ctx.inTableCell) {
    bonus += 1;
    reasons.push('table-context');
  }
  return { bonus, reasons };
}

function definitionBonus(node: ParsedTextNode, startLocal: number, endLocal: number): { bonus: number; reasons: string[] } {
  const before = node.text.slice(Math.max(0, startLocal - 56), startLocal);
  const after = node.text.slice(endLocal, endLocal + 40);
  if (/(?:^|\s)(?:is\s+)?(?:defined as|known as|called|refers to|stands for)\s+(?:the\s+|a\s+|an\s+)?$/i.test(before)) {
    return { bonus: 4, reasons: ['definition-context'] };
  }
  if (/^\s+(?:is|are)\s+(?:called|known as|defined as)\b/i.test(after)) {
    return { bonus: 4, reasons: ['definition-context'] };
  }
  if (/^\s+(?:is|are)\s+(?:a|an|the)\s+/i.test(after)) {
    return { bonus: 3, reasons: ['definition-context'] };
  }
  if (/:\s*$/.test(before)) return { bonus: 2, reasons: ['colon-context'] };
  return { bonus: 0, reasons: [] };
}

function gapIsWhitespace(node: ParsedTextNode, a: Tok, b: Tok): boolean {
  const between = node.text.slice(a.end - node.range.start, b.start - node.range.start);
  return /^\s+$/.test(between);
}

type PhraseWindow = { from: number; to: number; contentCount: number };

function enumeratePhrases(node: ParsedTextNode, toks: Tok[], maxLen: number): PhraseWindow[] {
  const out: PhraseWindow[] = [];
  if (maxLen < 2) return out;
  for (let i = 0; i < toks.length; i += 1) {
    const first = toks[i] as Tok;
    if (!eligibleWordTok(first)) continue;
    let content = 1;
    const maxJ = Math.min(toks.length - 1, i + maxLen - 1);
    for (let j = i + 1; j <= maxJ; j += 1) {
      const tok = toks[j] as Tok;
      if (tok.cls !== 'word') break;
      if (!gapIsWhitespace(node, toks[j - 1] as Tok, tok)) break;
      if (eligibleWordTok(tok)) content += 1;
      if (eligibleWordTok(tok) && content >= 2) out.push({ from: i, to: j, contentCount: content });
    }
  }
  return out;
}

function repeatedBonus(freq: number): number {
  return freq >= 2 ? Math.min(4, freq - 1) : 0;
}

function mathInner(raw: string): string {
  if (raw.startsWith('$$') && raw.endsWith('$$') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('\\(') && raw.endsWith('\\)') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('\\[') && raw.endsWith('\\]') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('$') && raw.endsWith('$') && raw.length >= 2) return raw.slice(1, -1);
  return raw;
}

function hasProperMathClosing(raw: string): boolean {
  if (raw.startsWith('$$')) return raw.endsWith('$$') && raw.length >= 4;
  if (raw.startsWith('\\(')) return raw.endsWith('\\)');
  if (raw.startsWith('\\[')) return raw.endsWith('\\]');
  if (raw.startsWith('$')) return raw.endsWith('$') && raw.length >= 2;
  return false;
}

function isSimpleMath(inner: string): boolean {
  const t = inner.trim();
  if (t.length < 1 || t.length > 48) return false;
  if (/[\r\n\\]/.test(t)) return false;
  return /^[\p{L}\p{N}\s+\-*/=^()[\]{}<>.,:;!?%|_]+$/u.test(t);
}

const KIND_ORDER: Record<CandidateKind, number> = {
  math: 0,
  unit: 1,
  chemistry: 2,
  phrase: 3,
  word: 4,
  number: 5,
  explicit: 6,
};

export function extractCandidates(parsed: ParsedDocument, input: GenerationInput): CandidateExtraction {
  const resolved = resolveDifficulty(input.difficulty ?? 50, input.options ?? {});
  const phraseMax = resolved.phraseMaxWords;
  const source = parsed.sourceMarkdown;
  const protectedSpans = parsed.protectedSpans;

  // Tokenize every prose node once; frequency maps span the whole document.
  const nodeToks = new Map<ParsedTextNode, Tok[]>();
  const wordFreq = new Map<string, number>();
  for (const node of parsed.textNodes) {
    const toks = tokenizeNode(node);
    nodeToks.set(node, toks);
    for (const tok of toks) {
      if (tok.cls === 'word') wordFreq.set(tok.normalized, (wordFreq.get(tok.normalized) ?? 0) + 1);
    }
  }
  const phraseFreq = new Map<string, number>();
  if (phraseMax >= 2) {
    for (const node of parsed.textNodes) {
      const toks = nodeToks.get(node) ?? [];
      for (const w of enumeratePhrases(node, toks, phraseMax)) {
        const key = toks
          .slice(w.from, w.to + 1)
          .map((t) => t.normalized)
          .join(' ');
        phraseFreq.set(key, (phraseFreq.get(key) ?? 0) + 1);
      }
    }
  }

  const pending: PendingCandidate[] = [];

  for (const node of parsed.textNodes) {
    const toks = nodeToks.get(node) ?? [];
    const ctx = contextBonus(node, parsed);

    const pushTokenCandidate = (tok: Tok, kind: CandidateKind, rangeStart: number, rangeEnd: number, score: number, reasons: string[], extraIneligible: string[] = []) => {
      const ineligibleReasons = [...extraIneligible];
      if (overlapsAny(rangeStart, rangeEnd, protectedSpans)) ineligibleReasons.push('protected-overlap');
      pending.push({
        surface: source.slice(rangeStart, rangeEnd),
        normalizedSurface: source.slice(rangeStart, rangeEnd).trim().toLowerCase(),
        kind,
        range: { start: rangeStart, end: rangeEnd },
        blockId: node.blockId,
        score: round2(score),
        reasons,
        eligible: ineligibleReasons.length === 0,
        ineligibleReasons,
      });
    };

    toks.forEach((tok, ti) => {
      const startLocal = tok.start - node.range.start;
      const endLocal = tok.end - node.range.start;

      if (tok.cls === 'number') {
        let score = 6 + ctx.bonus;
        const reasons = ['numeric-value', ...ctx.reasons];
        if (tok.digits === 1) score -= 2;
        if (tok.digits >= 4) {
          score += 1;
          reasons.push('multi-digit-number');
        }
        if (/[.eE/]/.test(tok.text)) {
          score += 1;
          reasons.push('precise-number');
        }
        pushTokenCandidate(tok, 'number', tok.start, tok.end, score, reasons);

        // Number + unit combinations (adjacent or single-space separated).
        const percentEnd = source[tok.end] === '%' ? tok.end + 1 : null;
        if (percentEnd !== null) {
          pushTokenCandidate(tok, 'unit', tok.start, percentEnd, 9 + ctx.bonus, ['number-with-unit', ...ctx.reasons]);
        } else {
          const next = toks[ti + 1];
          if (next && next.cls !== 'number') {
            const between = node.text.slice(endLocal, next.start - node.range.start);
            const hasDegree = between.includes('°');
            const isUnit =
              /^\s*°?\s*$/.test(between) &&
              (UNITS.has(next.normalized) || (hasDegree && /^[A-Z]$/.test(next.text)));
            if (isUnit) {
              pushTokenCandidate(tok, 'unit', tok.start, next.end, 9 + ctx.bonus, ['number-with-unit', ...ctx.reasons]);
            }
          }
        }
        return;
      }

      if (tok.cls === 'chemistry') {
        pushTokenCandidate(tok, 'chemistry', tok.start, tok.end, 8 + ctx.bonus, ['chemistry-formula', ...ctx.reasons]);
        return;
      }

      if (tok.cls === 'mixed') {
        pushTokenCandidate(tok, 'word', tok.start, tok.end, 0, [], ['mixed-alphanumeric']);
        return;
      }

      // Pure word token.
      const stopword = STOPWORDS.has(tok.normalized);
      const acronym = tok.acronym;
      const ineligible: string[] = [];
      if (stopword) ineligible.push('stopword');
      if (tok.letters < 3 && !acronym) ineligible.push('too-short');

      let score = 5 + ctx.bonus;
      const reasons: string[] = [];
      if (!stopword) reasons.push('content-word');
      reasons.push(...ctx.reasons);
      if (acronym && !stopword) {
        score += 3;
        reasons.push('acronym');
      } else if (!stopword && isCapitalizedTerm(tok)) {
        score += 2;
        reasons.push('capitalized-term');
      }
      if (!stopword && tok.letters >= 4 && /\p{Ll}\p{Lu}/u.test(tok.text)) {
        score += 1;
        reasons.push('camel-case-term');
      }
      if (!stopword && tok.letters >= 9) {
        score += 1;
        reasons.push('long-content-word');
      }
      const rep = repeatedBonus(wordFreq.get(tok.normalized) ?? 0);
      if (rep > 0 && !stopword) {
        score += rep;
        reasons.push('repeated-term');
      }
      if (!stopword) {
        const def = definitionBonus(node, startLocal, endLocal);
        if (def.bonus > 0) {
          score += def.bonus;
          reasons.push(...def.reasons);
        }
      }
      if (stopword) score = 0;
      pending.push({
        surface: tok.text,
        normalizedSurface: tok.normalized,
        kind: 'word',
        range: { start: tok.start, end: tok.end },
        blockId: node.blockId,
        score: round2(score),
        reasons: stopword ? [] : reasons,
        eligible: false,
        ineligibleReasons: ineligible,
      });
      // Eligibility is finalized above except for protected overlap:
      const last = pending[pending.length - 1] as PendingCandidate;
      if (overlapsAny(tok.start, tok.end, protectedSpans)) last.ineligibleReasons.push('protected-overlap');
      last.eligible = last.ineligibleReasons.length === 0;
    });

    // Phrase candidates (never across text-node boundaries, by construction).
    if (phraseMax >= 2) {
      for (const w of enumeratePhrases(node, toks, phraseMax)) {
        const first = toks[w.from] as Tok;
        const lastTok = toks[w.to] as Tok;
        const normalized = toks
          .slice(w.from, w.to + 1)
          .map((t) => t.normalized)
          .join(' ');
        let score = 5 + 1.25 * (w.contentCount - 1) + ctx.bonus;
        const reasons: string[] = ['multiword-phrase', ...ctx.reasons];
        if (first.acronym) {
          score += 3;
          reasons.push('acronym');
        } else if (isCapitalizedTerm(first)) {
          score += 2;
          reasons.push('capitalized-term');
        }
        const rep = repeatedBonus(phraseFreq.get(normalized) ?? 0);
        if (rep > 0) {
          score += rep;
          reasons.push('repeated-term');
        }
        const def = definitionBonus(node, first.start - node.range.start, lastTok.end - node.range.start);
        if (def.bonus > 0) {
          score += def.bonus;
          reasons.push(...def.reasons);
        }
        const ineligibleReasons: string[] = [];
        if (overlapsAny(first.start, lastTok.end, protectedSpans)) ineligibleReasons.push('protected-overlap');
        pending.push({
          surface: source.slice(first.start, lastTok.end),
          normalizedSurface: normalized,
          kind: 'phrase',
          range: { start: first.start, end: lastTok.end },
          blockId: node.blockId,
          score: round2(score),
          reasons,
          eligible: ineligibleReasons.length === 0,
          ineligibleReasons,
        });
      }
    }
  }

  // Atomic simple-math candidates from math protected spans.
  for (const span of protectedSpans) {
    if (span.kind !== 'inline-math' && span.kind !== 'display-math') continue;
    const raw = source.slice(span.range.start, span.range.end);
    const inner = mathInner(raw);
    const closed = hasProperMathClosing(raw);
    const simple = closed && isSimpleMath(inner);
    const blockId =
      span.blockId ??
      parsed.blocks.find((b) => span.range.start >= b.range.start && span.range.start < b.range.end)?.blockId ??
      parsed.blocks[0]?.blockId ??
      '';
    const ineligibleReasons: string[] = [];
    if (!closed) ineligibleReasons.push('unclosed-math');
    else if (!isSimpleMath(inner)) ineligibleReasons.push('math-not-simple');
    if (simple && !resolved.includeMathExpressions) ineligibleReasons.push('math-disabled-by-difficulty');
    const nonMathOverlap = protectedSpans.some(
      (s) =>
        s !== span &&
        !(s.kind === 'inline-math' || s.kind === 'display-math') &&
        span.range.start < s.range.end &&
        s.range.start < span.range.end,
    );
    if (nonMathOverlap) ineligibleReasons.push('protected-overlap');
    let score = 0;
    const reasons: string[] = [];
    if (simple) {
      const operators = countMatches(inner, /[+\-*/=^<>]/gu);
      score = 10 + Math.min(2, operators * 0.5) + (inner.trim().length >= 12 ? 1 : 0);
      reasons.push('math-expression');
    } else {
      reasons.push('complex-math');
    }
    pending.push({
      surface: raw,
      normalizedSurface: raw.trim().toLowerCase(),
      kind: 'math',
      range: { start: span.range.start, end: span.range.end },
      blockId,
      score: round2(score),
      reasons,
      eligible: ineligibleReasons.length === 0,
      ineligibleReasons,
    });
  }

  // Deterministic reading order for ids and occurrence numbering.
  pending.sort(
    (a, b) =>
      a.range.start - b.range.start ||
      b.range.end - a.range.end ||
      (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) ||
      (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0),
  );
  const occurrenceCounts = new Map<string, number>();
  const candidates: Candidate[] = pending.map((c, i) => {
    const occurrence = occurrenceCounts.get(c.normalizedSurface) ?? 0;
    occurrenceCounts.set(c.normalizedSurface, occurrence + 1);
    return {
      ...c,
      candidateId: `c${String(i + 1).padStart(6, '0')}`,
      occurrence,
    };
  });

  return { candidates, warnings: [] };
}

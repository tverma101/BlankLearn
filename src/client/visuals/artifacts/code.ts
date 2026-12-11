/** Computing artifacts: code traces and logic. Pure. */

import { bad, block, good, isRaw, list, num, object, raws, str, strs } from './read';
import type { Checked } from '../specs';

// --- trace -----------------------------------------------------------------------------

export type TraceStep = { line: number | null; vars: Array<[string, string]>; changed: string[]; list: string[] | null; mark: number[]; note: string; ask: string; out: string };
export type TraceSpec = { code: string[]; lang: string; steps: TraceStep[] };

const valueText = (v: unknown): string => {
  if (typeof v === 'string') return v.slice(0, 80);
  const text = JSON.stringify(v);
  return text === undefined ? '' : text.replace(/,(?=\S)/g, ', ').slice(0, 120);
};

export function parseTrace(source: string): Checked<TraceSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const v = raw.value;
  const code = block(Array.isArray(v.code) ? v.code.map(String).join('\n') : v.code, 4_000).split('\n').slice(0, 60);
  let vars = new Map<string, string>();
  const steps = raws(v.steps, 60).map((s): TraceStep => {
    const next = new Map(vars);
    for (const [name, value] of isRaw(s.vars) ? Object.entries(s.vars).slice(0, 12) : []) next.set(name.slice(0, 24), valueText(value));
    const changed = [...next].filter(([k, x]) => vars.get(k) !== x).map(([k]) => k);
    vars = next;
    const line = Math.round(num(s.line, 0, 0, 999));
    const items = Array.isArray(s.list ?? s.array) ? list(s.list ?? s.array, 24).map(valueText) : null;
    return { line: line >= 1 && line <= code.length && code[0] ? line : null, vars: [...next], changed, list: items, mark: list(s.mark ?? s.highlight, 24).map((m) => num(m, -1)), note: str(s.note ?? s.text ?? s.say, 400), ask: str(s.ask ?? s.predict, 300), out: block(s.out ?? s.output ?? s.prints, 400) };
  });
  if (!steps.length) return bad('Give it at least one step');
  if (!code[0] && !steps.some((s) => s.list)) return bad('Give it some code, or a list in each step');
  return good({ code: code[0] || code.length > 1 ? code : [], lang: str(v.lang ?? v.language, 20), steps });
}

// --- logic -----------------------------------------------------------------------------

export type Logic =
  | { op: 'var'; name: string }
  | { op: 'const'; value: boolean }
  | { op: 'not'; a: Logic }
  | { op: 'and' | 'or' | 'xor' | 'implies' | 'iff' | 'nand' | 'nor'; a: Logic; b: Logic };
export type LogicSpec = { vars: string[]; exprs: Array<{ text: string; tree: Logic }> };

const OPS: Array<[RegExp, string]> = [
  [/^(?:<->|<=>|↔|⇔|≡|iff\b)/i, 'iff'],
  [/^(?:->|=>|→|⇒|implies\b)/i, 'implies'],
  [/^(?:nand\b|↑)/i, 'nand'],
  [/^(?:nor\b|↓)/i, 'nor'],
  [/^(?:xor\b|⊕|\^)/i, 'xor'],
  [/^(?:and\b|&&?|∧|·|\*)/i, 'and'],
  [/^(?:or\b|\|\|?|∨|\+)/i, 'or'],
  [/^(?:not\b|!|¬|~)/i, 'not'],
  [/^\(/, '('],
  [/^\)/, ')']
];
/** Loosest first. */
const LEVELS: string[][] = [['iff'], ['implies'], ['or', 'nor'], ['xor'], ['and', 'nand']];
const SIGN: Record<string, string> = { not: '¬', and: '∧', or: '∨', xor: '⊕', implies: '→', iff: '↔', nand: '↑', nor: '↓' };

export function readLogic(text: string): Checked<Logic> {
  const tokens: string[] = [];
  let rest = text.trim().slice(0, 200);
  while (rest) {
    const op = OPS.find(([re]) => re.test(rest));
    const name = /^[A-Za-z]\w{0,9}/.exec(rest);
    const bit = /^[01](?!\w)/.exec(rest);
    const m = op ? op[0].exec(rest) : (name ?? bit);
    if (!m) return bad(`Unexpected “${rest[0]}”`);
    tokens.push(op ? op[1] : `$${m[0]}`);
    rest = rest.slice(m[0].length).trimStart();
  }
  let at = 0;
  const level = (n: number): Logic => {
    if (n === LEVELS.length) return unary();
    let a = level(n + 1);
    while ((LEVELS[n] as string[]).includes(tokens[at] ?? '')) {
      const op = tokens[at] as 'and';
      at += 1;
      // `a → b → c` reads as a → (b → c).
      a = { op, a, b: level((op as string) === 'implies' ? n : n + 1) };
    }
    return a;
  };
  const unary = (): Logic => {
    const t = tokens[at];
    at += 1;
    if (t === 'not') return { op: 'not', a: unary() };
    if (t === '(') {
      const inner = level(0);
      if (tokens[at] !== ')') throw new Error('Missing “)”');
      at += 1;
      return inner;
    }
    if (!t?.startsWith('$')) throw new Error(t ? `Unexpected “${t}”` : 'The expression ends too soon');
    const word = t.slice(1);
    return /^(?:true|1)$/i.test(word) ? { op: 'const', value: true } : /^(?:false|0)$/i.test(word) ? { op: 'const', value: false } : { op: 'var', name: word };
  };
  try {
    const tree = level(0);
    return at < tokens.length ? bad(`Unexpected “${(tokens[at] as string).replace('$', '')}”`) : good(tree);
  } catch (err) {
    return bad(err instanceof Error ? err.message : 'Couldn’t read the expression');
  }
}

export function evalLogic(t: Logic, env: Readonly<Record<string, boolean>>): boolean {
  switch (t.op) {
    case 'var':
      return env[t.name] ?? false;
    case 'const':
      return t.value;
    case 'not':
      return !evalLogic(t.a, env);
  }
  const [a, b] = [evalLogic(t.a, env), evalLogic(t.b, env)];
  switch (t.op) {
    case 'and':
      return a && b;
    case 'or':
      return a || b;
    case 'xor':
      return a !== b;
    case 'implies':
      return !a || b;
    case 'iff':
      return a === b;
    case 'nand':
      return !(a && b);
    case 'nor':
      return !(a || b);
  }
}

export function logicText(t: Logic, inner = false): string {
  if (t.op === 'var') return t.name;
  if (t.op === 'const') return t.value ? '1' : '0';
  if (t.op === 'not') return `${SIGN.not}${logicText(t.a, true)}`;
  const text = `${logicText(t.a, true)} ${SIGN[t.op]} ${logicText(t.b, true)}`;
  return inner ? `(${text})` : text;
}

/** The parts an expression is built from, smallest first, ending with itself. */
export function logicParts(t: Logic): Logic[] {
  const seen = new Map<string, Logic>();
  const walk = (n: Logic) => {
    if (n.op === 'var' || n.op === 'const') return;
    walk(n.a);
    if ('b' in n) walk(n.b);
    seen.set(logicText(n), n);
  };
  walk(t);
  return [...seen.values()];
}

const varsOf = (t: Logic): string[] => (t.op === 'var' ? [t.name] : t.op === 'const' ? [] : [...varsOf(t.a), ...('b' in t ? varsOf(t.b) : [])]);

/** Every row of the truth table: all false first, the last variable changing fastest. */
export function logicRows(vars: readonly string[]): Array<Record<string, boolean>> {
  return Array.from({ length: 2 ** vars.length }, (_, n) => Object.fromEntries(vars.map((v, i) => [v, Boolean((n >> (vars.length - 1 - i)) & 1)])));
}

export function parseLogic(source: string): Checked<LogicSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ expr: text });
  if (!raw.ok) return raw;
  const texts = strs(raw.value.exprs ?? raw.value.expressions ?? raw.value.expr ?? raw.value.expression, 3);
  const exprs: LogicSpec['exprs'] = [];
  for (const t of texts) {
    const tree = readLogic(t);
    if (!tree.ok) return bad(`“${t.slice(0, 60)}”: ${tree.error}`);
    exprs.push({ text: logicText(tree.value), tree: tree.value });
  }
  if (!exprs.length) return bad('Give it an expression, like "A and not B"');
  const vars = [...new Set(exprs.flatMap((e) => varsOf(e.tree)))].sort();
  if (!vars.length) return bad('Use at least one letter, like A');
  if (vars.length > 4) return bad('Use at most four letters');
  return good({ vars, exprs });
}

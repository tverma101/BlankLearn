/**
 * A small math-expression parser for ```plot blocks and interactive models.
 * The AI's text is parsed into closures, never passed to `eval` or
 * `new Function`, so a reply can only ever describe arithmetic on `x` (or on
 * the variables a model declares). Pure; no DOM.
 *
 * Accepts what people write on paper: `2x`, `x^2`, `-x^2` (= −(x²)),
 * `sin(x)`, `|x|`, `√x`, `π`, `x²`, `3·x`, and a leading `y =` or `f(x) =`.
 * `ln` is the natural log and `log` is base 10.
 */

export type Compiled = (x: number) => number;
/** An expression in several named variables. */
export type Formula = (env: Readonly<Record<string, number>>) => number;
export type FormulaResult = { ok: true; fn: Formula; text: string } | { ok: false; error: string };
export type ParseResult = { ok: true; fn: Compiled; text: string } | { ok: false; error: string };

export const MAX_EXPR_CHARS = 200;

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  arcsin: Math.asin,
  arccos: Math.acos,
  arctan: Math.atan,
  sec: (v) => 1 / Math.cos(v),
  csc: (v) => 1 / Math.sin(v),
  cot: (v) => 1 / Math.tan(v),
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  log10: Math.log10,
  log2: Math.log2,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  sign: Math.sign,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  hypot: Math.hypot,
  atan2: Math.atan2,
  mod: (a = 0, b = 1) => a - b * Math.floor(a / b),
  step: (v = 0) => (v >= 0 ? 1 : 0),
  fact: (n = 0) => {
    let out = 1;
    for (let k = 2; k <= Math.min(170, n); k += 1) out *= k;
    return n < 0 || !Number.isInteger(n) ? Number.NaN : n > 170 ? Infinity : out;
  },
  if: (test = 0, yes = 0, no = 0) => (test ? yes : no)
};

/** How many arguments each function takes: [fewest, most]. */
const ARITY: Record<string, [number, number]> = { min: [1, 8], max: [1, 8], pow: [2, 2], hypot: [1, 8], atan2: [2, 2], mod: [2, 2], if: [3, 3] };

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

/** Own names only: `constructor` or `__proto__` must never resolve through Object.prototype. */
const isFunction = (name: string) => Object.hasOwn(FUNCTIONS, name);
const isConstant = (name: string) => Object.hasOwn(CONSTANTS, name);

type Token = { kind: 'num'; value: number } | { kind: 'id'; value: string } | { kind: 'op'; value: string };

/** Typographic forms people paste: − × · ÷ ² ³ √ π. */
function normalize(source: string): string {
  return source
    .replace(/[−–]/g, '-')
    .replace(/[×·∙]/g, '*')
    .replace(/÷/g, '/')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/π/g, 'pi')
    .replace(/τ/g, 'tau')
    .replace(/√/g, 'sqrt')
    .replace(/\*\*/g, '^')
    .trim()
    .replace(/^(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, '');
}

function tokenize(text: string): Token[] | string {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(text.slice(i));
    if (num) {
      tokens.push({ kind: 'num', value: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[a-z\u0370-\u03ff][a-z0-9_\u0370-\u03ff]*/i.exec(text.slice(i));
    if (id) {
      tokens.push({ kind: 'id', value: id[0] });
      i += id[0].length;
      continue;
    }
    const compare = /^(?:<=|>=|<|>)/.exec(text.slice(i));
    if (compare) {
      tokens.push({ kind: 'op', value: compare[0] });
      i += compare[0].length;
      continue;
    }
    if ('+-*/^(),|'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    return `Unexpected “${ch}”`;
  }
  return tokens;
}

/** The known name this text spells: a variable exactly as declared, else a function or constant in any case. */
function known(name: string, vars: ReadonlySet<string>): string | null {
  if (vars.has(name)) return name;
  const lower = name.toLowerCase();
  return vars.has(lower) || isConstant(lower) || isFunction(lower) ? lower : null;
}

/** Split a run of letters like `xsin`, `sinx` or `pix` into known names, so `2pix` reads as 2·π·x. */
function splitName(name: string, vars: ReadonlySet<string>): string[] | null {
  const whole = known(name, vars);
  if (whole) return [whole];
  for (let cut = name.length - 1; cut > 0; cut -= 1) {
    const head = known(name.slice(0, cut), vars);
    if (head) {
      const rest = splitName(name.slice(cut), vars);
      if (rest) return [head, ...rest];
    }
  }
  return null;
}

class Parser {
  private at = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly vars: ReadonlySet<string>
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.at];
  }

  private isOp(value: string): boolean {
    const t = this.peek();
    return t?.kind === 'op' && t.value === value;
  }

  private expect(value: string): void {
    if (!this.isOp(value)) throw new Error(this.peek() ? `Expected “${value}”` : `Missing “${value}”`);
    this.at += 1;
  }

  parse(): Formula {
    const fn = this.compare();
    const rest = this.peek();
    if (rest) throw new Error(`Unexpected “${rest.kind === 'num' ? rest.value : rest.value}”`);
    return fn;
  }

  /** `a < b` is 1 when true and 0 when not, for `if(x < 2, …, …)`. */
  private compare(): Formula {
    const a = this.sum();
    const t = this.peek();
    if (t?.kind !== 'op' || !['<', '>', '<=', '>='].includes(t.value)) return a;
    this.at += 1;
    const b = this.sum();
    switch (t.value) {
      case '<':
        return (x) => (a(x) < b(x) ? 1 : 0);
      case '>':
        return (x) => (a(x) > b(x) ? 1 : 0);
      case '<=':
        return (x) => (a(x) <= b(x) ? 1 : 0);
      default:
        return (x) => (a(x) >= b(x) ? 1 : 0);
    }
  }

  private sum(): Formula {
    let left = this.product();
    for (;;) {
      if (this.isOp('+')) {
        this.at += 1;
        const a = left;
        const b = this.product();
        left = (x) => a(x) + b(x);
      } else if (this.isOp('-')) {
        this.at += 1;
        const a = left;
        const b = this.product();
        left = (x) => a(x) - b(x);
      } else return left;
    }
  }

  /** Starts a factor that can follow another with no sign: `2x`, `x(x+1)`, `3 sin(x)`. */
  private startsFactor(): boolean {
    const t = this.peek();
    return Boolean(t && (t.kind === 'num' || t.kind === 'id' || (t.kind === 'op' && t.value === '(')));
  }

  private product(): Formula {
    let left = this.unary();
    for (;;) {
      if (this.isOp('*')) {
        this.at += 1;
        const a = left;
        const b = this.unary();
        left = (x) => a(x) * b(x);
      } else if (this.isOp('/')) {
        this.at += 1;
        const a = left;
        const b = this.unary();
        left = (x) => a(x) / b(x);
      } else if (this.startsFactor()) {
        const a = left;
        const b = this.power();
        left = (x) => a(x) * b(x);
      } else return left;
    }
  }

  private unary(): Formula {
    if (this.isOp('-')) {
      this.at += 1;
      const a = this.unary();
      return (x) => -a(x);
    }
    if (this.isOp('+')) {
      this.at += 1;
      return this.unary();
    }
    return this.power();
  }

  /** Right-associative, and tighter than a leading minus: -x^2 is −(x²), 2^3^2 is 2^9. */
  private power(): Formula {
    const base = this.primary();
    if (!this.isOp('^')) return base;
    this.at += 1;
    const exponent = this.unary();
    return (x) => Math.pow(base(x), exponent(x));
  }

  private primary(): Formula {
    const t = this.peek();
    if (!t) throw new Error('The expression ends too soon');
    if (t.kind === 'num') {
      this.at += 1;
      const v = t.value;
      return () => v;
    }
    if (t.kind === 'op' && t.value === '(') {
      this.at += 1;
      const inner = this.sum();
      this.expect(')');
      return inner;
    }
    if (t.kind === 'op' && t.value === '|') {
      this.at += 1;
      const inner = this.sum();
      this.expect('|');
      return (x) => Math.abs(inner(x));
    }
    if (t.kind === 'id') {
      this.at += 1;
      const whole = known(t.value, this.vars);
      if (whole && !this.vars.has(whole) && isFunction(whole) && this.isOp('(')) return this.call(whole);
      const parts = splitName(t.value, this.vars);
      if (!parts) {
        const names = [...this.vars];
        throw new Error(`Unknown name “${t.value}”. Use ${names.length > 1 ? `one of ${names.slice(0, 8).join(', ')}` : `${names[0] ?? 'numbers'}${names.length ? ' as the variable' : ''}`}`);
      }
      if (parts.length > 1) {
        // Re-read the run as separate names: `pix` → pi·x, `xsin(x)` → x·sin(x).
        this.tokens.splice(this.at, 0, ...parts.slice(1).map((value) => ({ kind: 'id', value }) as Token));
      }
      const name = parts[0] as string;
      if (this.vars.has(name)) return (env) => env[name] ?? Number.NaN;
      if (isConstant(name)) {
        const v = CONSTANTS[name] as number;
        return () => v;
      }
      if (isFunction(name)) {
        // `sin x` without brackets: the next factor is the argument.
        const fn = FUNCTIONS[name] as (v: number) => number;
        const arg = this.power();
        return (x) => fn(arg(x));
      }
    }
    throw new Error(`Unexpected “${t.value}”`);
  }

  private call(name: string): Formula {
    this.expect('(');
    const args: Formula[] = [this.compare()];
    while (this.isOp(',')) {
      this.at += 1;
      args.push(this.compare());
    }
    this.expect(')');
    const [fewest, most] = Object.hasOwn(ARITY, name) ? (ARITY[name] as [number, number]) : [1, 1];
    if (args.length < fewest || args.length > most) {
      throw new Error(`${name}() takes ${fewest === most ? fewest : `${fewest} to ${most}`} argument${most === 1 ? '' : 's'}`);
    }
    const fn = FUNCTIONS[name] as (...v: number[]) => number;
    if (args.length === 1) {
      const a = args[0] as Formula;
      return (x) => fn(a(x));
    }
    return (x) => fn(...args.map((a) => a(x)));
  }
}

/** Parse an expression in the named variables. Errors read like a hint, not a stack trace. */
export function parseFormula(source: string, vars: readonly string[]): FormulaResult {
  if (source.length > MAX_EXPR_CHARS) return { ok: false, error: `Too long (over ${MAX_EXPR_CHARS} characters)` };
  const text = normalize(source);
  if (!text) return { ok: false, error: 'Empty expression' };
  const tokens = tokenize(text);
  if (typeof tokens === 'string') return { ok: false, error: tokens };
  try {
    return { ok: true, fn: new Parser(tokens, new Set(vars)).parse(), text };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read the expression' };
  }
}

/** Parse one expression in x. */
export function parseExpression(source: string): ParseResult {
  const parsed = parseFormula(source, ['x']);
  if (!parsed.ok) return parsed;
  const env = { x: 0 };
  const { fn, text } = parsed;
  return {
    ok: true,
    text,
    fn: (x) => {
      env.x = x;
      return fn(env);
    }
  };
}

/** A number, or a constant expression like "-2pi" or "pi/2". */
export function numberOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const parsed = parseFormula(v, []);
  if (!parsed.ok) return null;
  const n = parsed.fn({});
  return Number.isFinite(n) ? n : null;
}

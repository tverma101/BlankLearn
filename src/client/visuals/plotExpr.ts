/**
 * A small math-expression parser for ```plot blocks. The AI's text is
 * parsed into closures, never passed to `eval` or `new Function`, so a reply
 * can only ever describe arithmetic on `x`. Pure; no DOM.
 *
 * Accepts what people write on paper: `2x`, `x^2`, `-x^2` (= −(x²)),
 * `sin(x)`, `|x|`, `√x`, `π`, `x²`, `3·x`, and a leading `y =` or `f(x) =`.
 * `ln` is the natural log and `log` is base 10.
 */

export type Compiled = (x: number) => number;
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
  pow: Math.pow
};

/** How many arguments each function takes: [fewest, most]. */
const ARITY: Record<string, [number, number]> = { min: [1, 8], max: [1, 8], pow: [2, 2] };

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
    const id = /^[a-z][a-z0-9]*/i.exec(text.slice(i));
    if (id) {
      tokens.push({ kind: 'id', value: id[0].toLowerCase() });
      i += id[0].length;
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

/** Split a run of letters like `xsin`, `sinx` or `pix` into known names, so `2pix` reads as 2·π·x. */
function splitName(name: string): string[] | null {
  if (name === 'x' || isConstant(name) || isFunction(name)) return [name];
  for (let cut = name.length - 1; cut > 0; cut -= 1) {
    const head = name.slice(0, cut);
    if (head === 'x' || isConstant(head) || isFunction(head)) {
      const rest = splitName(name.slice(cut));
      if (rest) return [head, ...rest];
    }
  }
  return null;
}

class Parser {
  private at = 0;
  constructor(private readonly tokens: Token[]) {}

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

  parse(): Compiled {
    const fn = this.sum();
    const rest = this.peek();
    if (rest) throw new Error(`Unexpected “${rest.kind === 'num' ? rest.value : rest.value}”`);
    return fn;
  }

  private sum(): Compiled {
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

  private product(): Compiled {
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

  private unary(): Compiled {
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
  private power(): Compiled {
    const base = this.primary();
    if (!this.isOp('^')) return base;
    this.at += 1;
    const exponent = this.unary();
    return (x) => Math.pow(base(x), exponent(x));
  }

  private primary(): Compiled {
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
      if (isFunction(t.value) && this.isOp('(')) return this.call(t.value);
      const parts = splitName(t.value);
      if (!parts) throw new Error(`Unknown name “${t.value}”. Use x as the variable`);
      if (parts.length > 1) {
        // Re-read the run as separate names: `pix` → pi·x, `xsin(x)` → x·sin(x).
        this.tokens.splice(this.at, 0, ...parts.slice(1).map((value) => ({ kind: 'id', value }) as Token));
      }
      const name = parts[0] as string;
      if (name === 'x') return (x) => x;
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

  private call(name: string): Compiled {
    this.expect('(');
    const args: Compiled[] = [this.sum()];
    while (this.isOp(',')) {
      this.at += 1;
      args.push(this.sum());
    }
    this.expect(')');
    const [fewest, most] = Object.hasOwn(ARITY, name) ? (ARITY[name] as [number, number]) : [1, 1];
    if (args.length < fewest || args.length > most) {
      throw new Error(`${name}() takes ${fewest === most ? fewest : `${fewest} to ${most}`} argument${most === 1 ? '' : 's'}`);
    }
    const fn = FUNCTIONS[name] as (...v: number[]) => number;
    if (args.length === 1) {
      const a = args[0] as Compiled;
      return (x) => fn(a(x));
    }
    return (x) => fn(...args.map((a) => a(x)));
  }
}

/** Parse one expression in x. Errors read like a hint, not a stack trace. */
export function parseExpression(source: string): ParseResult {
  if (source.length > MAX_EXPR_CHARS) return { ok: false, error: `Too long (over ${MAX_EXPR_CHARS} characters)` };
  const text = normalize(source);
  if (!text) return { ok: false, error: 'Empty expression' };
  const tokens = tokenize(text);
  if (typeof tokens === 'string') return { ok: false, error: tokens };
  try {
    return { ok: true, fn: new Parser(tokens).parse(), text };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read the expression' };
  }
}

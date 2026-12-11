/**
 * JSON the way AI models write it. Three things go wrong often enough to
 * repair before parsing: LaTeX with single backslashes (`"\frac{1}{2}"`
 * parses, silently, as a form feed and "rac"), real line breaks inside a
 * string, and commas before a closing bracket. Pure; only ever JSON.parse.
 */

/** Commands that begin with a JSON escape letter (n, r, t), where the backslash is ambiguous. */
const LATEX = new Set(
  (
    'nabla neq neg nleq ngeq nmid notin nexists nparallel natural nolimits ' +
    'rho right rightarrow rightleftharpoons rangle rceil rfloor rbrace rvert rVert Rightarrow ' +
    'theta tau text textbf textit times tan tanh tfrac tilde top triangle therefore to'
  ).split(' ')
);
/** The same, but also plausible as a line break or tab followed by a word: LaTeX only inside $…$. */
const LATEX_IN_MATH = new Set(['nu', 'ne', 'ni', 'not', 'rm', 'ref', 'tag', 'th', 'top', 'right']);

function escapeAt(text: string, i: number, inMath: boolean): string {
  const c = text[i + 1] ?? '';
  if (c === '"' || c === '\\' || c === '/') return `\\${c}`;
  const run = /^[A-Za-z]+/.exec(text.slice(i + 1))?.[0] ?? '';
  const double = `\\\\${c}`;
  if (c === 'u') return /^[0-9a-f]{4}/i.test(text.slice(i + 2)) ? '\\u' : double;
  // A backspace or form feed never belongs in a lesson: it is \beta or \frac.
  if (c === 'b' || c === 'f') return run.length > 1 ? double : `\\${c}`;
  if (c === 'n' || c === 'r' || c === 't') {
    const latex = inMath ? LATEX.has(run) || LATEX_IN_MATH.has(run) : LATEX.has(run) && !LATEX_IN_MATH.has(run);
    return latex || (c === 'r' && run.length > 1) ? double : `\\${c}`;
  }
  return c ? double : '\\\\';
}

/** The text with those slips repaired. Text that was already right comes back unchanged. */
export function repairJson(text: string): string {
  let out = '';
  let inString = false;
  let dollars = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inString) {
      if (ch === '\\') {
        out += escapeAt(text, i, dollars % 2 === 1);
        i += 1;
      } else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '';
      else if (ch === '\t') out += '\\t';
      else {
        if (ch === '"') inString = false;
        else if (ch === '$') dollars += 1;
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      // A field that is all LaTeX is math without needing dollar signs.
      dollars = /"(?:tex|math|latex|formula)"\s*:\s*$/.test(out.slice(-24)) ? 1 : 0;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] as string)) j += 1;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/** Parse AI-written JSON, or undefined when it can't be read at all. */
export function parseLoose(text: string): unknown {
  for (const candidate of [repairJson(text), text]) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next reading.
    }
  }
  return undefined;
}

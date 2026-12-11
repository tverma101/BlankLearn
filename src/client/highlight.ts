/**
 * A small syntax highlighter: comments, strings, numbers, keywords and calls
 * for the languages learners meet. A few patterns rather than a grammar per
 * language, so it costs a couple of kilobytes. Pure.
 */

export type Token = readonly [kind: 'com' | 'str' | 'num' | 'key' | 'fn' | 'tag' | '', text: string];

type Family = 'c' | 'hash' | 'sql' | 'dash' | 'html' | 'css' | 'json' | 'percent' | 'asm';
/** Fence name → what to call it, how it reads, and the spellings people use. */
const LANGUAGES: ReadonlyArray<readonly [name: string, family: Family | null, fences: string]> = [
  ['JavaScript', 'c', 'js javascript jsx mjs cjs node'],
  ['TypeScript', 'c', 'ts typescript tsx'],
  ['Python', 'hash', 'py python python3 py3'],
  ['Java', 'c', 'java'],
  ['C', 'c', 'c h'],
  ['C++', 'c', 'cpp c++ cc cxx hpp'],
  ['C#', 'c', 'cs csharp c#'],
  ['Go', 'c', 'go golang'],
  ['Rust', 'c', 'rust rs'],
  ['Swift', 'c', 'swift'],
  ['Kotlin', 'c', 'kotlin kt'],
  ['Scala', 'c', 'scala'],
  ['Dart', 'c', 'dart'],
  ['PHP', 'c', 'php'],
  ['Ruby', 'hash', 'rb ruby'],
  ['R', 'hash', 'r'],
  ['Julia', 'hash', 'julia jl'],
  ['Shell', 'hash', 'sh bash zsh shell console'],
  ['YAML', 'hash', 'yaml yml'],
  ['TOML', 'hash', 'toml'],
  ['SQL', 'sql', 'sql postgresql postgres mysql sqlite'],
  ['Haskell', 'dash', 'hs haskell'],
  ['Lua', 'dash', 'lua'],
  ['HTML', 'html', 'html htm xml svg vue'],
  ['CSS', 'css', 'css scss less'],
  ['JSON', 'json', 'json jsonc json5'],
  ['LaTeX', 'percent', 'latex tex'],
  ['MATLAB', 'percent', 'matlab octave'],
  ['Assembly', 'asm', 'asm assembly nasm mips'],
  ['Pseudocode', 'c', 'pseudocode pseudo algorithm'],
  ['Markdown', null, 'md markdown'],
  ['Text', null, 'text txt plain plaintext']
];
const BY_FENCE = new Map(LANGUAGES.flatMap(([name, family, fences]) => fences.split(' ').map((f) => [f, { name, family }] as const)));

const find = (lang: string | null) => (lang ? BY_FENCE.get(lang.toLowerCase()) : undefined);

/** "Python" for a ```py fence; what the fence says when it's a language we don't know. */
export const codeName = (lang: string | null): string | null => find(lang)?.name ?? (lang && /^[\w+#.-]{1,20}$/.test(lang) ? lang : null);

const words = (s: string) => new Set(s.split(' '));
const COMMON = 'if else for while do return break continue switch case default class new this try catch finally throw import export from as in of true false null';
const KEYWORDS: Record<Exclude<Family, 'html'>, Set<string>> = {
  c: words(
    `${COMMON} const let var function async await yield typeof instanceof extends implements interface type enum public private protected static final abstract void int long short byte char float double bool boolean string unsigned signed struct union typedef sizeof namespace using template virtual override delete undefined nullptr nil super package func defer go chan map range select fn mut impl trait pub match use mod where self Self loop unsafe ref guard protocol init deinit throws val fun object when is lateinit end then procedure algorithm until repeat to foreach echo auto inline`
  ),
  hash: words(
    `${COMMON} def elif pass lambda with yield async await not and or is None True False del global nonlocal raise except assert self match end module require begin rescue ensure unless until puts then fi done esac function local echo export nil elsif attr_accessor library TRUE FALSE NULL NA struct mutable using`
  ),
  sql: words(
    'select from where insert into values update set delete create table drop alter add column primary key foreign references join inner left right outer full cross on group by order having limit offset distinct as and or not null is in like between exists union all case when then else end count sum avg min max index view with int integer varchar text date default unique check begin commit rollback asc desc over partition'
  ),
  dash: words('let in where if then else case of do data type class instance module import deriving newtype local function end return for while repeat until nil true false and or not elseif break True False'),
  css: words('important media import keyframes supports root from to and not only'),
  json: words('true false null'),
  percent: words('function end if else elseif for while return switch case otherwise true false begin section subsection frac'),
  asm: words('mov add sub mul div push pop call ret jmp je jne jz jnz jg jl cmp test lea and or xor not shl shr nop int li la lw sw addi beq bne syscall move')
};

const STRING = String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'|` + '`(?:\\\\[\\s\\S]|[^`\\\\])*`?';
const NUMBER = String.raw`\b(?:0[xX][\da-fA-F]+|0[bB][01]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z%]*`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;
const COMMENT: Record<Exclude<Family, 'html'>, string> = {
  c: String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`,
  hash: String.raw`(?<![\w$&{])#[^\n]*`,
  sql: String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`,
  dash: String.raw`--[^\n]*`,
  css: String.raw`\/\*[\s\S]*?(?:\*\/|$)`,
  json: String.raw`\/\/[^\n]*`,
  percent: String.raw`(?<!\\)%[^\n]*`,
  asm: String.raw`[;#][^\n]*`
};
const patterns = new Map<Family, RegExp>();
function patternFor(family: Exclude<Family, 'html'>): RegExp {
  let re = patterns.get(family);
  if (!re) {
    // LaTeX and MATLAB use ' for primes and transposes, not strings.
    re = new RegExp(`(${COMMENT[family]})|(${family === 'percent' ? '"[^"\\n]*"' : STRING})|(${NUMBER})|(${family === 'percent' ? String.raw`\\[A-Za-z]+|` : ''}${WORD})`, 'g');
    patterns.set(family, re);
  }
  re.lastIndex = 0;
  return re;
}

const MARKUP = /(<!--[\s\S]*?(?:-->|$))|(<\/?[A-Za-z][\w:-]*|\/?>)|("[^"\n]*"|'[^'\n]*')|([A-Za-z_:@][\w:.-]*)(?==)/g;
/** Past this, colour isn't worth the wait. */
const MAX_CHARS = 20_000;

export function tokens(code: string, lang: string | null): Token[] {
  const family = find(lang)?.family;
  if (!family || code.length > MAX_CHARS) return [['', code]];
  const out: Token[] = [];
  let at = 0;
  const push = (kind: Token[0], from: number, text: string) => {
    if (!kind) return;
    if (from > at) out.push(['', code.slice(at, from)]);
    out.push([kind, text]);
    at = from + text.length;
  };
  if (family === 'html') {
    for (const m of code.matchAll(MARKUP)) push(m[1] ? 'com' : m[2] ? 'tag' : m[3] ? 'str' : 'key', m.index, m[0]);
  } else {
    const keys = KEYWORDS[family];
    const re = patternFor(family);
    for (let m = re.exec(code); m; m = re.exec(code)) {
      const text = m[0];
      const next = code.slice(re.lastIndex, re.lastIndex + 40);
      const isKey = keys.has(family === 'sql' || family === 'asm' ? text.toLowerCase() : text);
      push(
        m[1] ? 'com' : m[2] ? (family === 'json' && /^\s*:/.test(next) ? 'key' : 'str') : m[3] ? 'num' : isKey || text.startsWith('\\') || (family === 'css' && /^\s*:[^:]/.test(next)) ? 'key' : /^\(/.test(next) ? 'fn' : '',
        m.index,
        text
      );
    }
  }
  if (at < code.length) out.push(['', code.slice(at)]);
  return out;
}

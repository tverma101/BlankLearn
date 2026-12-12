/**
 * A slide's Markdown as what PowerPoint can hold: styled runs of text,
 * paragraphs (with real bullets and numbers), code and tables. Math has no
 * plain-text form there, so it is written with symbols, fractions as a/b and
 * real superscripts and subscripts. Pure.
 */

import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { aiMarkdown } from '../mathText';

export type Run = { text: string; b?: boolean; i?: boolean; strike?: boolean; code?: boolean; href?: string; shift?: 'sup' | 'sub' };
export type Para = { runs: Run[]; level?: number; list?: 'bullet' | { start: number }; center?: boolean };
export type Block = { kind: 'text'; paras: Para[] } | { kind: 'code'; lines: string[] } | { kind: 'table'; rows: Run[][][] };

type MdNode = { type: string; value?: string; url?: string; alt?: string | null; ordered?: boolean; start?: number | null; checked?: boolean | null; children?: MdNode[] };

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const parse = (text: string) => (processor.parse(text) as unknown as MdNode).children ?? [];

// --- math ------------------------------------------------------------------------------

/** Commands drawn as one symbol. Names not listed (sin, log) keep their letters. */
const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '•', degree: '°',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', cong: '≅', propto: '∝', ll: '≪', gg: '≫',
  infty: '∞', partial: '∂', nabla: '∇', sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
  to: '→', rightarrow: '→', longrightarrow: '⟶', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', implies: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔', rightleftharpoons: '⇌', uparrow: '↑', downarrow: '↓', mapsto: '↦',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', wedge: '∧', vee: '∨', oplus: '⊕', otimes: '⊗', perp: '⊥', parallel: '∥', angle: '∠', triangle: '△', therefore: '∴', because: '∵',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', prime: '′', hbar: 'ℏ', ell: 'ℓ', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', mid: '|', vert: '|', Vert: '‖',
  quad: '  ', qquad: '   '
};
/** Marks over a letter that plain text can carry. */
const ACCENTS: Record<string, string> = { bar: '̄', overline: '̄', hat: '̂', widehat: '̂', tilde: '̃', dot: '̇', ddot: '̈' };
const SILENT = new Set(['displaystyle', 'textstyle', 'limits', 'nolimits', 'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'hline', 'nonumber']);
const FRACTIONS = new Set(['frac', 'dfrac', 'tfrac', 'cfrac']);
const WRAPPERS = new Set(['text', 'textbf', 'textit', 'textrm', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathbb', 'mathcal', 'operatorname', 'boldsymbol', 'ce', 'vec', 'boxed', 'underline', 'phantom']);

const plain = (runs: readonly Run[]) => runs.map((r) => r.text).join('');
/** A fraction's or root's part, in brackets when it is more than one term. */
const grouped = (runs: Run[]): Run[] => (/^[\p{L}\p{N}.]*$/u.test(plain(runs)) ? runs : [{ text: '(' }, ...runs, { text: ')' }]);

/** LaTeX as runs a slide can show, with powers and indices raised and lowered. */
export function mathRuns(tex: string): Run[] {
  let at = 0;
  /** One argument: a {group}, a command with its own arguments, or a single character. */
  const argument = (): Run[] => {
    while (tex[at] === ' ') at += 1;
    if (tex[at] === '{') {
      at += 1;
      return read('}');
    }
    return at < tex.length ? one() : [];
  };
  const one = (): Run[] => {
    const ch = String.fromCodePoint(tex.codePointAt(at) ?? 32);
    at += ch.length;
    if (ch === '{') return read('}');
    if (ch === '^' || ch === '_') {
      const shift = ch === '^' ? 'sup' : 'sub';
      const runs = argument();
      // A degree sign reads as one, not as a raised ring.
      if (shift === 'sup' && plain(runs) === '∘') return [{ text: '°' }];
      return runs.map((r) => ({ ...r, shift: r.shift ?? shift }));
    }
    if (ch === '\\') return command();
    if (ch === '&' || ch === '~' || /\s/.test(ch)) return [{ text: ' ' }];
    return [{ text: ch === '-' ? '−' : ch === "'" ? '′' : ch }];
  };
  const command = (): Run[] => {
    const name = /^[a-zA-Z]+/.exec(tex.slice(at))?.[0] ?? '';
    if (!name) {
      const ch = tex[at] ?? '';
      at += 1;
      if (ch === '\\') return [{ text: '; ' }];
      return ch === '!' || !ch ? [] : [{ text: ',;: '.includes(ch) ? ' ' : ch }];
    }
    at += name.length;
    if (FRACTIONS.has(name)) return [...grouped(argument()), { text: '/' }, ...grouped(argument())];
    if (name === 'sqrt') {
      const index = /^\s*\[([^\]]*)\]/.exec(tex.slice(at));
      if (index) at += index[0].length;
      return [...(index ? [{ text: index[1] ?? '', shift: 'sup' as const }] : []), { text: '√' }, ...grouped(argument())];
    }
    if (name === 'begin' || name === 'end') {
      // An array's column letters ({cc}) are layout, not maths.
      if (plain(argument()) === 'array' && name === 'begin') argument();
      return [];
    }
    if (ACCENTS[name]) {
      const runs = argument();
      const text = plain(runs);
      return [...text].length === 1 ? [{ text: text + ACCENTS[name] }] : runs;
    }
    if (WRAPPERS.has(name)) return argument();
    if (SILENT.has(name)) {
      // \left. and \right. draw nothing.
      if ((name === 'left' || name === 'right') && tex[at] === '.') at += 1;
      return [];
    }
    return [{ text: SYMBOLS[name] ?? name }];
  };
  const read = (until?: string): Run[] => {
    const out: Run[] = [];
    while (at < tex.length) {
      if (tex[at] === until) {
        at += 1;
        break;
      }
      if (tex[at] === '}') at += 1;
      else out.push(...one());
    }
    return out;
  };
  const runs = read();
  // Neighbours that look the same become one run, with the spacing LaTeX would not have shown closed up.
  const out: Run[] = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && last.shift === run.shift) last.text = (last.text + run.text).replace(/ {2,}/g, ' ');
    else out.push({ ...run });
  }
  if (out[0]) out[0].text = out[0].text.trimStart();
  const end = out[out.length - 1];
  if (end) end.text = end.text.trimEnd();
  return out.filter((r) => r.text);
}

// --- Markdown --------------------------------------------------------------------------

type Style = Omit<Run, 'text'>;

function inline(nodes: readonly MdNode[], style: Style, out: Run[]): Run[] {
  for (const node of nodes) {
    const children = node.children ?? [];
    if (node.type === 'text' || node.type === 'html') out.push({ ...style, text: (node.value ?? '').replace(/\s*\n\s*/g, ' ') });
    else if (node.type === 'inlineCode') out.push({ ...style, text: node.value ?? '', code: true });
    else if (node.type === 'math' || node.type === 'inlineMath') out.push(...mathRuns(node.value ?? '').map((r) => ({ ...style, ...r })));
    else if (node.type === 'break') out.push({ ...style, text: ' ' });
    else if (node.type === 'emphasis') inline(children, { ...style, i: true }, out);
    else if (node.type === 'strong') inline(children, { ...style, b: true }, out);
    else if (node.type === 'delete') inline(children, { ...style, strike: true }, out);
    else if (node.type === 'link') inline(children, /^https?:/i.test(node.url ?? '') ? { ...style, href: node.url } : style, out);
    else if (node.type === 'image' || node.type === 'imageReference') out.push({ ...style, i: true, text: node.alt || 'Picture', ...(/^https?:/i.test(node.url ?? '') ? { href: node.url } : {}) });
    else inline(children, style, out);
  }
  return out;
}

/** One line of text (a title, a point, a quote): never read as a list, heading or quote of its own. */
export function lineRuns(text: string): Run[] {
  const out: Run[] = [];
  for (const block of parse(`⁠${text.replace(/\s*\n\s*/g, ' ')}`)) inline(block.children ?? [], {}, out);
  if (out[0]) out[0].text = out[0].text.replace('⁠', '');
  return out.filter((r) => r.text);
}

function walk(nodes: readonly MdNode[], level: number, style: Style, out: Block[]): void {
  const push = (para: Para) => {
    if (!para.runs.some((r) => r.text.trim())) return;
    const last = out[out.length - 1];
    if (last?.kind === 'text') last.paras.push(para);
    else out.push({ kind: 'text', paras: [para] });
  };
  for (const node of nodes) {
    const children = node.children ?? [];
    switch (node.type) {
      case 'paragraph':
        push({ runs: inline(children, style, []), level });
        break;
      case 'heading':
        push({ runs: inline(children, { ...style, b: true }, []), level });
        break;
      case 'html':
        push({ runs: [{ ...style, text: node.value ?? '' }], level });
        break;
      case 'math':
        push({ runs: mathRuns(node.value ?? ''), center: true });
        break;
      case 'blockquote':
        walk(children, level, { ...style, i: true }, out);
        break;
      case 'code':
        out.push({ kind: 'code', lines: (node.value ?? '').replace(/\t/g, '  ').split('\n') });
        break;
      case 'table':
        out.push({ kind: 'table', rows: children.map((row) => (row.children ?? []).map((cell) => inline(cell.children ?? [], {}, []))) });
        break;
      case 'list':
        for (const item of children) {
          const [first, ...rest] = item.children ?? [];
          const lead = first?.type === 'paragraph' ? inline(first.children ?? [], style, []) : [];
          if (typeof item.checked === 'boolean') lead.unshift({ text: item.checked ? '☑ ' : '☐ ' });
          push({ runs: lead, level, list: node.ordered ? { start: node.start ?? 1 } : 'bullet' });
          walk(first && first.type !== 'paragraph' ? [first, ...rest] : rest, level + 1, style, out);
        }
        break;
      default:
        break;
    }
  }
}

/** Body text or speaker notes, block by block. */
export function blocksOf(markdown: string): Block[] {
  const out: Block[] = [];
  walk(parse(aiMarkdown(markdown)), 0, {}, out);
  return out;
}

import { blockKind } from '../visuals/specs';

/** `body` in a fence its own backticks can't close. */
function fenced(lang: string, body: string): string {
  const marks = '`'.repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `\n\n${marks}${lang}\n${body}\n${marks}`;
}

/** A question may carry its code and its picture as fields of their own, which an AI gets right more often than a fence inside JSON. */
export function withExtras(prompt: string, { code, lang, language, visual }: Record<string, unknown>): string {
  let out = '';
  if (typeof code === 'string' && code.trim()) {
    const name = [lang, language].find((l): l is string => typeof l === 'string' && /^[\w+#.-]{1,20}$/.test(l)) ?? '';
    out += fenced(name, code.replace(/\s+$/, '').replace(/^\n+/, ''));
  }
  if (visual && typeof visual === 'object' && !Array.isArray(visual)) {
    const { kind, type, ...spec } = visual as Record<string, unknown>;
    const name = typeof kind === 'string' ? kind : typeof type === 'string' ? type : '';
    const body = JSON.stringify(spec);
    if (blockKind(name, body)) out += fenced(name, body);
  }
  if (prompt.trim()) return out && !prompt.includes(out.trim()) ? prompt.trim() + out : prompt;
  // No prompt text: the code or picture itself is the question, kept rather
  // than dropped (an empty prompt would fail quiz validation downstream).
  return out.trim();
}

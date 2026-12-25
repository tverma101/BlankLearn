/**
 * Audio overviews (#295): a short two-voice script of the learner's notes,
 * read aloud by the browser's own speechSynthesis (speech.ts). No audio
 * leaves the device and there is no server cost. The script either comes
 * from the learner's AI in a reply (an ```audio-overview block, parsed and
 * shape-checked here) or is built on the device from a note's sentences.
 * Where the browser has no voice, callers hide the controls (speech.ts).
 */

import { stripEmphasis } from '../../core/card-text';
import { parseLoose } from '../visuals/json';
import { speakText, type SynthLike, type UtteranceLike, type VoiceLike } from '../speech';

export type ScriptLine = { speaker: 'A' | 'B'; text: string };
export type AudioScript = { title: string; lines: ScriptLine[] };

/** Said in Ask AI, so replies can carry an audio-overview block. */
export const AUDIO_FORMAT =
  'When the learner asks for an audio overview, put the script in one ```audio-overview fenced block holding JSON like {"title": "...", "lines": [{"speaker": "A", "text": "..."}, {"speaker": "B", "text": "..."}]}. Two voices talk through the material: A hosts and asks, B explains and answers. Keep lines short (one or two sentences), alternate speakers, use only what the attached notes support, and keep the explanation outside the block short.';

const MAX_LINES = 80;
const MAX_LINE_CHARS = 500;

/** The script in a reply, shape-checked; null when there is none usable. */
export function parseAudioScript(text: string): AudioScript | null {
  const fence = /(?:```|~~~)audio-overview[^\n]*\n([\s\S]*?)(?:```|~~~|$)/i.exec(text);
  const body = fence ? fence[1] : /^\s*\{[\s\S]*\}\s*$/.test(text) ? text : null;
  if (!body) return null;
  const value = parseLoose(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.lines)) return null;
  const lines: ScriptLine[] = [];
  for (const raw of record.lines) {
    if (!raw || typeof raw !== 'object') return null;
    const line = raw as Record<string, unknown>;
    if (line.speaker !== 'A' && line.speaker !== 'B') return null;
    if (typeof line.text !== 'string' || !line.text.replace(/\s+/g, ' ').trim()) return null;
    lines.push({ speaker: line.speaker, text: line.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS) });
  }
  if (lines.length < 2 || lines.length > MAX_LINES) return null;
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.replace(/\s+/g, ' ').trim().slice(0, 120) : 'Audio overview';
  return { title, lines };
}

/** A reply split around its first audio-overview block, as splitAtQuiz does for quizzes. */
export function splitAtAudio(text: string): { before: string; after: string } {
  const block = /(?:```|~~~)audio-overview[^\n]*\n[\s\S]*?(?:```|~~~|$)/i;
  const at = block.exec(text);
  if (!at) return { before: text.trim(), after: '' };
  return { before: text.slice(0, at.index).trim(), after: text.slice(at.index + at[0].length).trim() };
}

/**
 * A device-built script for when no AI script is at hand: the note's own
 * sentences, handed between the two voices, with a short host opening.
 * Nothing is sent anywhere; the words are the learner's own note text.
 */
export function scriptFromMarkdown(markdown: string, title = 'Audio overview'): AudioScript {
  const spoken = stripEmphasis(
    markdown
      .replace(/```[\s\S]*?(?:```|$)/g, ' ')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*`$~]/g, ' ')
  );
  const sentences = (spoken.match(/[^.!?\n]+[.!?]+["'”’)\]]*|[^.!?\n]+\n|[^.!?\n]+$/g) ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 12)
    .slice(0, 24);
  const lines: ScriptLine[] = [{ speaker: 'A', text: `Let's go through ${title} together.` }];
  sentences.forEach((sentence, i) => {
    lines.push({ speaker: i % 2 === 0 ? 'B' : 'A', text: sentence.length > MAX_LINE_CHARS ? `${sentence.slice(0, MAX_LINE_CHARS - 1)}…` : sentence });
  });
  if (lines.length === 1) lines.push({ speaker: 'B', text: 'This note is still short. Add a few sentences and the overview will have more to say.' });
  lines.push({ speaker: 'A', text: 'That covers the main points. Try recalling them from memory next.' });
  return { title, lines: lines.slice(0, MAX_LINES) };
}

/** Two distinct voices for the two speakers: the default first, then another. */
export function pickTwoVoices(voices: readonly VoiceLike[]): [VoiceLike | undefined, VoiceLike | undefined] {
  if (!voices.length) return [undefined, undefined];
  const first = voices.find((v) => v.default) ?? voices[0];
  const second = voices.find((v) => v !== first && (v.name ?? v.lang) !== (first?.name ?? first?.lang)) ?? voices.find((v) => v !== first) ?? first;
  return [first, second];
}

/**
 * Read a script aloud, line by line, alternating the two voices. Returns
 * false where there is no speech engine. Stopping is cancelSpeech in
 * speech.ts, which also ends this chain.
 */
export function speakScript(
  script: AudioScript,
  synth: SynthLike | undefined,
  makeUtterance: (text: string) => UtteranceLike | undefined,
  onLine?: (index: number) => void,
  onEnd?: () => void,
  onInterrupt?: () => void
): boolean {
  if (!synth || !script.lines.length) return false;
  let voices: VoiceLike[] = [];
  try {
    voices = synth.getVoices() ?? [];
  } catch {
    voices = [];
  }
  const [voiceA, voiceB] = pickTwoVoices(voices);
  let index = 0;
  const playLine = (): boolean => {
    const line = script.lines[index];
    if (!line) {
      onEnd?.();
      return true;
    }
    onLine?.(index);
    return speakText(line.text, {
      voice: line.speaker === 'A' ? voiceA : voiceB,
      ...(onInterrupt ? { onInterrupt } : {}),
      onEnd: () => {
        index += 1;
        if (index >= script.lines.length) onEnd?.();
        else playLine();
      }
    }, synth, makeUtterance);
  };
  return playLine();
}

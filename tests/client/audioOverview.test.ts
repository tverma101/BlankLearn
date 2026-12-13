import { describe, expect, it, vi } from 'vitest';
import { parseAudioScript, pickTwoVoices, scriptFromMarkdown, speakScript, splitAtAudio, type AudioScript } from '../../src/client/ai/audioOverview';
import type { SynthLike, UtteranceLike, VoiceLike } from '../../src/client/speech';

const SCRIPT: AudioScript = {
  title: 'Cells',
  lines: [
    { speaker: 'A', text: 'Welcome to cells.' },
    { speaker: 'B', text: 'Mitochondria make ATP.' },
    { speaker: 'A', text: 'And the nucleus?' }
  ]
};

describe('audio script parsing', () => {
  it('reads a fenced audio-overview block', () => {
    const text = 'Here you go:\n\n```audio-overview\n' + JSON.stringify(SCRIPT) + '\n```\n';
    expect(parseAudioScript(text)).toEqual(SCRIPT);
    expect(splitAtAudio(text).before).toBe('Here you go:');
  });

  it('refuses malformed scripts rather than reading them wrong', () => {
    for (const bad of [
      JSON.stringify({ title: 'x', lines: [{ speaker: 'A', text: 'only one line here' }] }),
      JSON.stringify({ title: 'x', lines: [{ speaker: 'C', text: 'who am i speaking' }, { speaker: 'A', text: 'second line here' }] }),
      JSON.stringify({ title: 'x', lines: [{ speaker: 'A', text: '  ' }, { speaker: 'B', text: 'second line here' }] }),
      'no fence and no json at all',
      JSON.stringify({ lines: 'nope' })
    ]) {
      expect(parseAudioScript(bad), bad).toBeNull();
    }
  });
});

describe('a script built on the device', () => {
  it('hands the note sentences between the two voices and skips code', () => {
    const script = scriptFromMarkdown(
      '# Cells\n\nThe mitochondria makes ATP for the cell. The nucleus holds the DNA.\n\n```\nsecret code words stay out\n```\n\nRibosomes build proteins.',
      'Cells'
    );
    expect(script.title).toBe('Cells');
    expect(script.lines[0]).toEqual({ speaker: 'A', text: "Let's go through Cells together." });
    expect(script.lines.map((l) => l.speaker)).toEqual(['A', 'B', 'A', 'B', 'A']);
    expect(script.lines.map((l) => l.text).join(' ')).not.toContain('secret code');
    expect(script.lines.map((l) => l.text).join(' ')).toContain('makes ATP');
  });
});

describe('two voices', () => {
  const voices: VoiceLike[] = [
    { lang: 'en-US', name: 'Host Voice', default: true },
    { lang: 'en-US', name: 'Guest Voice' },
    { lang: 'en-GB', name: 'Other Voice' }
  ];

  it('picks two distinct voices, default first', () => {
    const [a, b] = pickTwoVoices(voices);
    expect(a?.name).toBe('Host Voice');
    expect(b?.name).toBe('Guest Voice');
    expect(pickTwoVoices([])).toEqual([undefined, undefined]);
  });

  it('reads line by line, alternating voices, reporting each line', async () => {
    const spoken: UtteranceLike[] = [];
    const synth: SynthLike = {
      getVoices: () => voices,
      speak: (u) => {
        spoken.push(u as UtteranceLike);
        queueMicrotask(() => (u as UtteranceLike).onend?.());
      },
      cancel: () => undefined
    };
    const makeUtterance = (text: string): UtteranceLike => ({ text, lang: '', voice: null, rate: 1, onend: null, onerror: null });
    const seen: number[] = [];
    let ended = false;
    expect(speakScript(SCRIPT, synth, makeUtterance, (i) => seen.push(i), () => {
      ended = true;
    })).toBe(true);
    await vi.waitFor(() => expect(ended).toBe(true));
    expect(seen).toEqual([0, 1, 2]);
    expect(spoken.map((u) => u.text)).toEqual(['Welcome to cells.', 'Mitochondria make ATP.', 'And the nucleus?']);
    expect(spoken.map((u) => u.voice?.name)).toEqual(['Host Voice', 'Guest Voice', 'Host Voice']);
  });

  it('speaks nothing where there is no engine', () => {
    const makeUtterance = (text: string): UtteranceLike => ({ text, lang: '', voice: null, rate: 1, onend: null, onerror: null });
    expect(speakScript(SCRIPT, undefined, makeUtterance)).toBe(false);
  });
});

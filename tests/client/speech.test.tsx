// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Flashcards from '../../src/client/components/Flashcards';
import {
  cancelSpeech,
  parseSpeechPrefs,
  pickVoice,
  showSpeechControls,
  speakText,
  spokenText,
  voiceLanguages,
  type SynthLike,
  type UtteranceLike,
  type VoiceLike
} from '../../src/client/speech';
import type { StudyCard } from '../../src/core/facts';
import { count, openSettings, setOption } from './playing';

const VOICES: VoiceLike[] = [
  { lang: 'en-US', name: 'Samantha', default: true },
  { lang: 'es-ES', name: 'Monica' },
  { lang: 'en-GB', name: 'Daniel' }
];

class FakeUtterance implements UtteranceLike {
  lang = '';
  voice: VoiceLike | null = null;
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

/** A mocked speechSynthesis: records utterances, holds voices back until told. */
function installSpeech(initial: VoiceLike[] = VOICES) {
  let voices = initial;
  const listeners = new Set<() => void>();
  const spoken: FakeUtterance[] = [];
  const synth: SynthLike & { speak: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> } = {
    getVoices: () => voices,
    speak: vi.fn((u: unknown) => {
      spoken.push(u as FakeUtterance);
    }),
    cancel: vi.fn(() => {}),
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener)
  };
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return {
    synth,
    spoken,
    /** Simulate the browser's voices arriving (Chrome) or changing. */
    setVoices(next: VoiceLike[]) {
      voices = next;
      listeners.forEach((l) => l());
    },
    lastText: () => spoken[spoken.length - 1]?.text
  };
}

const card1: StudyCard = {
  id: 'card_0000000000000001',
  kind: 'definition',
  term: '**Mitochondria**',
  definition: 'The powerhouse of the cell',
  context: '',
  line: 1
};
const card2: StudyCard = {
  id: 'card_0000000000000002',
  kind: 'definition',
  term: '**Glucose**',
  definition: 'Sugar made by photosynthesis',
  context: '',
  line: 2
};

/** Whether the settings offer spelling, which needs a voice. */
function offersSpell() {
  openSettings();
  const found = screen.queryByRole('button', { name: 'Spell' }) !== null;
  openSettings();
  return found;
}

/** Flashcards with a real pass behind it, like StudySet's sorting. */
function Harness({ cards }: { cards: StudyCard[] }) {
  const [known, setKnown] = useState<string[]>([]);
  const [learning, setLearning] = useState<string[]>([]);
  return (
    <Flashcards
      cards={cards}
      starred={[]}
      known={known}
      learning={learning}
      onSort={(id, pile) => {
        setKnown((k) => (pile === 'known' ? [...k.filter((x) => x !== id), id] : k.filter((x) => x !== id)));
        setLearning((l) => (pile === 'learning' ? [...l.filter((x) => x !== id), id] : l.filter((x) => x !== id)));
      }}
      onToggleStar={() => {}}
      onRestart={(keepKnown) => {
        setKnown(keepKnown);
        setLearning([]);
      }}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('speech utility', () => {
  it('uses a local voice offline, but retains the explicitly selected voice online', () => {
    const remote = { lang: 'es-ES', name: 'Remote', default: true, localService: false };
    const local = { lang: 'es-ES', name: 'Local', localService: true };
    const fake = installSpeech([remote, local]);
    const online = vi.spyOn(Navigator.prototype, 'onLine', 'get');
    try {
      online.mockReturnValue(false);
      speakText('Hola', { voice: remote }, fake.synth, (t) => new FakeUtterance(t));
      expect(fake.spoken.at(-1)?.voice).toBe(local);
      speakText('Hola', { lang: 'es-ES' }, fake.synth, (t) => new FakeUtterance(t));
      expect(fake.spoken.at(-1)?.voice).toBe(local);
      online.mockReturnValue(true);
      speakText('Hola', { voice: remote }, fake.synth, (t) => new FakeUtterance(t));
      expect(fake.spoken.at(-1)?.voice).toBe(remote);
    } finally {
      online.mockRestore();
    }
  });

  it('exits active Spell, cancels playback and restores affordances on real connectivity events', () => {
    const remote = { lang: 'es-ES', name: 'Remote', localService: false };
    const fake = installSpeech([remote]);
    const online = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true);
    try {
      render(<Harness cards={[card1, card2]} />);
      setOption('Practise', 'Spell');
      const input = screen.getByLabelText(/Type the term/) as HTMLInputElement;
      input.focus();
      fireEvent.change(input, { target: { value: 'Unsubmitted answer' } });
      expect(fake.spoken.at(-1)?.voice).toBe(remote);
      const cancels = fake.synth.cancel.mock.calls.length;
      online.mockReturnValue(false);
      fireEvent(window, new Event('offline'));
      expect(screen.queryByLabelText(/Type the term/)).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Flashcards' }));
      expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
      expect(offersSpell()).toBe(false);
      expect(fake.synth.cancel.mock.calls.length).toBeGreaterThan(cancels);
      expect(speakText('Hola', { voice: remote }, fake.synth, (t) => new FakeUtterance(t))).toBe(false);
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
      setOption('Practise', 'Spell');
      expect((screen.getByLabelText(/Type the term/) as HTMLInputElement).value).toBe('');
      expect(fake.lastText()).toBe('Mitochondria');
      expect(fake.spoken.at(-1)?.voice).toBe(remote);
    } finally {
      online.mockRestore();
    }
  });

  it('retains a voice with unknown locality, and promotes a genuinely late local voice offline', () => {
    const remote = { lang: 'es-ES', name: 'Remote', localService: false };
    const unknown = { lang: 'en-US', name: 'Unknown' };
    const local = { lang: 'en-US', name: 'Local', localService: true };
    const fake = installSpeech([remote]);
    const online = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
    try {
      render(<Harness cards={[card1]} />);
      expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
      act(() => fake.setVoices([remote, unknown]));
      fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
      expect(fake.spoken.at(-1)?.voice).toBe(unknown);
      act(() => fake.setVoices([remote, unknown, local]));
      expect(speakText('Hello', { voice: unknown }, fake.synth, (t) => new FakeUtterance(t))).toBe(true);
      expect(fake.spoken.at(-1)?.voice).toBe(local);
    } finally {
      online.mockRestore();
    }
  });

  it('hides controls for a silent empty engine and restores them when voices arrive later', () => {
    vi.useFakeTimers();
    try {
      const fake = installSpeech([]);
      render(<Harness cards={[card1, card2]} />);
      setOption('Practise', 'Spell');
      expect(screen.getByLabelText(/Type the term/)).toBeTruthy();
      act(() => vi.advanceTimersByTime(5_000));
      expect(screen.queryByLabelText(/Type the term/)).toBeNull();
      expect(offersSpell()).toBe(false);
      expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
      act(() => fake.setVoices(VOICES));
      setOption('Practise', 'Spell');
      expect(fake.lastText()).toBe('Mitochondria');
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('pickVoice prefers exact, then prefix, then the default voice', () => {
    expect(pickVoice(VOICES, 'es-ES')?.name).toBe('Monica');
    expect(pickVoice(VOICES, 'ES-es')?.name).toBe('Monica');
    expect(pickVoice(VOICES, 'en')?.name).toBe('Samantha');
    expect(pickVoice(VOICES, 'en-GB')?.name).toBe('Daniel');
    expect(pickVoice(VOICES, 'fr-FR')?.name).toBe('Samantha');
    expect(pickVoice(VOICES, '')?.name).toBe('Samantha');
    expect(pickVoice([], 'en')).toBeUndefined();
    expect(voiceLanguages(VOICES)).toEqual(['en-GB', 'en-US', 'es-ES']);
  });

  it('speakText speaks with the picked voice and language, cancelling first', () => {
    const fake = installSpeech();
    const end = vi.fn();
    expect(speakText('Hola', { lang: 'es-ES', onEnd: end }, fake.synth, (t) => new FakeUtterance(t))).toBe(true);
    expect(fake.synth.cancel).toHaveBeenCalledTimes(1);
    const said = fake.spoken[0]!;
    expect(said.text).toBe('Hola');
    expect(said.lang).toBe('es-ES');
    expect(said.voice?.name).toBe('Monica');
    said.onend?.();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('speakText does nothing without an engine, and cancelSpeech is safe there too', () => {
    expect(speakText('Hola', { lang: 'es' }, undefined)).toBe(false);
    expect(() => cancelSpeech(undefined)).not.toThrow();
  });

  it('spokenText drops single-star emphasis, links and strikethrough', () => {
    expect(spokenText('*cell* and _deep_ [ATP](https://example.com/x) ~~old~~')).toBe('cell and deep ATP old');
    expect(spokenText('## Heading cell')).toBe('Heading cell');
  });

  it('spokenText drops Markdown marks and reads a blank as "blank"', () => {
    expect(spokenText('The **cell** has a \\_\\_\\_\\_')).toBe('The cell has a blank');
    expect(spokenText('Mitochondria ![diagram](media:abcdef12)')).toBe('Mitochondria');
  });

  it('reads a long text in short chunks, in order, ending once', () => {
    const { synth, spoken } = installSpeech();
    const sentence = 'The cell makes energy in its mitochondria every day.';
    const long = Array.from({ length: 6 }, () => sentence).join(' ');
    const end = vi.fn();
    expect(speakText(long, { onEnd: end }, synth, (t) => new FakeUtterance(t))).toBe(true);
    expect(spoken).toHaveLength(1);
    let guard = 0;
    while (end.mock.calls.length === 0 && guard < 10) {
      spoken[spoken.length - 1]!.onend?.();
      guard += 1;
    }
    expect(end).toHaveBeenCalledTimes(1);
    expect(spoken.length).toBeGreaterThan(1);
    for (const u of spoken) expect(u.text.length).toBeLessThanOrEqual(180);
    expect(spoken.map((u) => u.text).join(' ')).toBe(long);
  });

  it('stopping speech does not start the next chunk', () => {
    const { synth, spoken } = installSpeech();
    const end = vi.fn();
    const long = Array.from({ length: 6 }, () => 'The cell makes energy in its mitochondria every day.').join(' ');
    speakText(long, { onEnd: end }, synth, (t) => new FakeUtterance(t));
    cancelSpeech(synth);
    spoken[0]!.onend?.();
    expect(spoken).toHaveLength(1);
    expect(end).not.toHaveBeenCalled();
  });

  it('controls show until voices settle empty, then hide; identical with no engine', () => {
    expect(showSpeechControls({ supported: true, voices: [], loaded: false })).toBe(true);
    expect(showSpeechControls({ supported: true, voices: [], loaded: true })).toBe(false);
    expect(showSpeechControls({ supported: true, voices: VOICES, loaded: true })).toBe(true);
    expect(showSpeechControls({ supported: false, voices: [], loaded: true })).toBe(false);
  });

  it('speech prefs parse field by field with safe fallbacks', () => {
    expect(parseSpeechPrefs(null)).toEqual({ termLang: '', definitionLang: '', autoplay: false });
    expect(parseSpeechPrefs('{"termLang":"es-ES","definitionLang":7,"autoplay":true}')).toEqual({
      termLang: 'es-ES',
      definitionLang: '',
      autoplay: true
    });
    expect(parseSpeechPrefs('{"termLang":"../etc","autoplay":"yes"}')).toEqual({
      termLang: '',
      definitionLang: '',
      autoplay: false
    });
  });
});

describe('flashcard speech controls', () => {
  it('hides itself where the browser has no speech synthesis', () => {
    render(<Harness cards={[card1, card2]} />);
    expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
    expect(offersSpell()).toBe(false);
    expect(screen.queryByLabelText('Term language')).toBeNull();
    // Cards still work as before.
    expect(screen.getByRole('button', { name: 'Flip card' }).textContent).toContain('Mitochondria');
  });

  it('hides itself once voices have settled with no voice at all', () => {
    const fake = installSpeech([]);
    render(<Harness cards={[card1]} />);
    // Chrome starts empty: controls wait for voiceschanged before hiding.
    expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
    act(() => fake.setVoices([]));
    expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
    expect(offersSpell()).toBe(false);
  });

  it('offers languages once voices arrive, and keeps a saved choice listed', () => {
    localStorage.setItem('blanklearn:speech:v1', JSON.stringify({ termLang: 'fr-FR', definitionLang: '', autoplay: false }));
    const fake = installSpeech([]);
    render(<Harness cards={[card1]} />);
    act(() => fake.setVoices(VOICES));
    openSettings();
    const termLang = screen.getByLabelText('Term language') as HTMLSelectElement;
    expect(termLang.value).toBe('fr-FR');
    expect([...termLang.options].map((o) => o.value)).toContain('es-ES');
  });

  it('Listen reads the showing side in that side\'s language; Stop cancels', () => {
    const fake = installSpeech();
    render(<Harness cards={[card1, card2]} />);
    openSettings();
    fireEvent.change(screen.getByLabelText('Term language'), { target: { value: 'es-ES' } });
    fireEvent.change(screen.getByLabelText('Definition language'), { target: { value: 'en-GB' } });

    fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(fake.lastText()).toBe('Mitochondria');
    expect(fake.spoken[0]!.lang).toBe('es-ES');

    // While speaking the button stops; flipping cancels speech too.
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    const cancels = fake.synth.cancel.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Flip card' }));
    expect(fake.synth.cancel.mock.calls.length).toBeGreaterThan(cancels);

    fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(fake.lastText()).toBe('The powerhouse of the cell');
    expect(fake.spoken[fake.spoken.length - 1]!.lang).toBe('en-GB');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
  });

  it('autoplay reads each new card and flip, and saves the choice', () => {
    const fake = installSpeech();
    render(<Harness cards={[card1, card2]} />);
    expect(fake.spoken).toHaveLength(0);

    setOption('Read aloud by itself', 'On');
    expect(fake.lastText()).toBe('Mitochondria');
    expect(JSON.parse(localStorage.getItem('blanklearn:speech:v1') ?? '{}').autoplay).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Flip card' }));
    expect(fake.lastText()).toBe('The powerhouse of the cell');

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(fake.lastText()).toBe('Glucose');
  });

  it('cancels speech on unmount', () => {
    const fake = installSpeech();
    const { unmount } = render(<Harness cards={[card1]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
    const cancels = fake.synth.cancel.mock.calls.length;
    unmount();
    expect(fake.synth.cancel.mock.calls.length).toBeGreaterThan(cancels);
  });
});

describe('spell mode', () => {
  function openSpell() {
    setOption('Practise', 'Spell');
  }

  it('speaks the term, hides it behind the definition, and grades the typing', () => {
    const fake = installSpeech();
    render(<Harness cards={[card1, card2]} />);
    openSpell();

    expect(fake.lastText()).toBe('Mitochondria');
    const prompt = document.querySelector('.spell-card');
    expect(prompt?.textContent).toContain('powerhouse');
    expect(prompt?.textContent).not.toContain('Mitochondria');

    // Case and trailing punctuation do not matter (existing answer matching).
    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: 'MITOCHONDRIA.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText('Correct.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(count()).toBe('2 of 2');
    expect(fake.lastText()).toBe('Glucose');
  });

  it('shows the term after a miss and sorts it still learning', () => {
    installSpeech();
    render(<Harness cards={[card1, card2]} />);
    openSpell();
    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: 'chloroplast' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/The term is/)).toBeTruthy();
    expect(document.body.textContent).toContain('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(count()).toBe('2 of 2');
  });

  it('Don\'t know counts as a miss, and "I was right" rescues a typed answer', () => {
    installSpeech();
    render(<Harness cards={[card1, card2]} />);
    openSpell();
    fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    expect(screen.getByText(/The term is/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I was right' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: 'glucoze' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(screen.getByRole('button', { name: 'I was right' }));
    expect(screen.getByText('Marked right.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText(/Pass done: 1 known, 1 still learning/)).toBeTruthy();
  });

  it('counts an omitted accent as a misspelling (spelling is the exercise)', () => {
    installSpeech();
    const cafe: StudyCard = { id: 'card_0000000000000003', kind: 'definition', term: 'café', definition: 'A coffee house', context: '', line: 3 };
    render(<Harness cards={[cafe, card2]} />);
    openSpell();
    const input = screen.getByLabelText('Type the term you heard');
    fireEvent.change(input, { target: { value: 'cafe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(document.querySelector('.play.is-right')).toBeNull();
    expect(document.body.textContent).toContain('café');
  });

  it('credits USA for U.S.A. (punctuation aside) and shows the exact spelling', () => {
    installSpeech();
    const usa: StudyCard = { id: 'card_0000000000000004', kind: 'definition', term: 'U.S.A.', definition: 'Country in North America', context: '', line: 4 };
    render(<Harness cards={[usa, card2]} />);
    openSpell();
    const input = screen.getByLabelText('Type the term you heard');
    fireEvent.change(input, { target: { value: 'USA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(document.querySelector('.play.is-right')).toBeTruthy();
    expect(document.body.textContent).toContain('U.S.A.');
  });

  it.each([
    ['Fe²⁺', 'Fe²⁻'],
    ['Cl⁻', 'Cl'],
    ['Cl–', 'Cl'],
    ['Cl-', 'Cl.'],
    ['Cl-.', 'Cl'],
    ['(-1)', '1'],
    ['Fe²⁺', 'Fe2-.'],
    ['1/2', '12'],
    ['3.14', '314'],
    ['3.14', '31.4'],
    ['World War II (1939–1945)', 'World War II 19391945'],
    ['The 3.14 rule (approximation)', 'The 314 rule approximation'],
    ['Ratio 1:2', 'Ratio 1-2'],
    ['Groups 1 2 (separate)', 'Groups 12 separate'],
    ['1:2', '12'],
    ['1–2', '12'],
    ['1-2', '12'],
    ['2!', '2'],
    ['2!', '2.'],
    ['x+y', 'xy'],
    ['$x-y$', 'xy'],
    ['$x-1$', 'x1'],
    ['m / s', 'm s'],
    ['kg/mol', 'kg mol'],
    ['V = IR', 'V IR'],
    ['10³', '103'],
    ['2¹⁰', '210'],
    ['6.02 × 10²³', '6.02 x 1023'],
    ['C#', 'C'],
    ['5!', '5'],
    ['n!', 'n'],
  ])('does not erase meaningful notation in Spell: %s vs %s', (term, wrong) => {
    installSpeech();
    const stem: StudyCard = { id: 'card_stem', kind: 'definition', term, definition: 'STEM notation', context: '', line: 1 };
    render(<Harness cards={[stem, card2]} />);
    openSpell();
    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: wrong } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/The term is/)).toBeTruthy();
    expect(document.querySelector('.play.is-right')).toBeNull();
  });

  it.each([
    ['Vitamin B-12', 'vitamin B12'],
    ['COVID-19', 'COVID19'],
    ['B-12', 'B12'],
    ['A-B testing', 'AB testing'],
    ['World War II (1939–1945)', 'World War II 1939–1945'],
    ['World War II (1939 – 1945)', 'World War II 1939-1945'],
    ['The 3.14 rule (approximation)', 'The 3.14 rule approximation'],
    ['Ratio 1:2 (example)', 'Ratio 1 : 2 example'],
    ['co-operate', 'cooperate'],
    ['x+y', 'x+y.'],
    ['Fe²⁺', 'Fe2+.'],
    ['2!', '2!.'],
    ['10³', '10^3'],
    ['6.02 × 10²³', '6.02 x 10^23'],
    ['C#', 'c#.'],
    ['H₂O', 'H2O'],
    ['x²', 'x2'],
    ['3.14', '3.140'],
    ['1/2', '1 / 2'],
    ["Ohm's law (V = IR)", "Ohm's law V=IR"],
    ['Mitochondria — powerhouse of the cell', 'Mitochondria powerhouse of the cell'],
    ['Krebs cycle / citric acid cycle', 'Krebs cycle citric acid cycle'],
  ])('credits legitimate spelling or notation variants: %s vs %s', (term, typed) => {
    installSpeech();
    const card: StudyCard = { id: 'card_variant', kind: 'definition', term, definition: 'A study term', context: '', line: 1 };
    render(<Harness cards={[card, card2]} />);
    openSpell();
    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(document.querySelector('.play.is-right')).toBeTruthy();
  });

  it('credits equivalent chemistry notation without erasing its charge', () => {
    installSpeech();
    const ion: StudyCard = { id: 'card_ion', kind: 'definition', term: 'Fe²⁺', definition: 'Iron(II) cation', context: '', line: 1 };
    render(<Harness cards={[ion, card2]} />);
    openSpell();
    fireEvent.change(screen.getByLabelText('Type the term you heard'), { target: { value: 'Fe2+' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText('Correct.')).toBeTruthy();
  });

  it('gives no typo allowance in Spell', () => {
    installSpeech();
    render(<Harness cards={[card1, card2]} />);
    openSpell();
    const input = screen.getByLabelText('Type the term you heard');
    fireEvent.change(input, { target: { value: 'mitochondri' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(document.querySelector('.play.is-right')).toBeNull();
  });

  it('replays the term with Listen to the term', () => {
    const fake = installSpeech();
    render(<Harness cards={[card1]} />);
    openSpell();
    const before = fake.spoken.length;
    // The auto-spoken term is still "speaking" in the mock until it ends, so
    // stop first, then listen again.
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Listen to the term' }));
    expect(fake.spoken.length).toBe(before + 1);
    expect(fake.lastText()).toBe('Mitochondria');
  });
});

/**
 * Browser speech synthesis for study cards (#285): read a side aloud, with a
 * language per side, and speak the term in Spell mode.
 *
 * This uses the browser engine, not an app server. Some browser voices need
 * a network; prefer local ones when the browser is offline. There is no
 * dependency for any other feature. Where the browser has no speech
 * synthesis (or, once voices have loaded, no voice at all) the controls hide
 * themselves. The functions take the synthesis engine as an argument (the
 * real `window.speechSynthesis` by default) so tests can mock it.
 */
import { stripEmphasis, stripMarkdownImages } from '../core/card-text';
import { clientStorage } from './clientStorage';
import { useEffect, useState } from 'react';

/** The parts of a voice this app reads. `SpeechSynthesisVoice` satisfies it. */
export type VoiceLike = {
  lang: string;
  name?: string;
  default?: boolean;
  localService?: boolean;
};

/** The parts of `SpeechSynthesis` this app uses. */
export type SynthLike = {
  getVoices(): VoiceLike[];
  speak(utterance: unknown): void;
  cancel(): void;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
};

/** The parts of `SpeechSynthesisUtterance` this app sets. */
export type UtteranceLike = {
  text: string;
  lang: string;
  voice: VoiceLike | null;
  rate: number;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

export type SpeakOptions = {
  /** BCP-47 language for this side; empty means the browser default. */
  lang?: string;
  /** An explicit voice (an audio overview's second speaker); wins over `lang`. */
  voice?: VoiceLike;
  /** Called when the utterance ends or errors (never on cancel alone in some browsers). */
  onEnd?: () => void;
  /** Called when other speech takes over, or this is stopped, before it ended. */
  onInterrupt?: () => void;
};

/**
 * Card Markdown as it is read aloud: emphasis (bold and single-star alike),
 * links (their label only), headings and strikethrough dropped, a blank
 * spoken as "blank". Left in, the voice reads the marks and the web address.
 */
export const spokenText = (md: string) =>
  stripEmphasis(
    stripMarkdownImages(md)
      .replace(/(?:\\_){2,}/g, 'blank')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  )
    .replace(/~~|`|\$/g, '')
    .replace(/\\(.)/g, '$1')
    .trim();

/** The browser's synthesis engine, or undefined where there is none. */
export function defaultSynth(): SynthLike | undefined {
  if (typeof window === 'undefined') return undefined;
  const synth = window.speechSynthesis as SynthLike | undefined;
  return synth && typeof synth.speak === 'function' && typeof synth.getVoices === 'function' ? synth : undefined;
}

export function defaultUtterance(text: string): UtteranceLike | undefined {
  if (typeof window === 'undefined') return undefined;
  const Ctor = window.SpeechSynthesisUtterance as (new (text: string) => UtteranceLike) | undefined;
  return typeof Ctor === 'function' ? new Ctor(text) : undefined;
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Prefer confirmed local voices, but keep unknown engines usable offline. */
function usableVoices(voices: VoiceLike[], offline: boolean): VoiceLike[] {
  if (!offline) return voices;
  const local = voices.filter(voice => voice.localService === true);
  return local.length ? local : voices.filter(voice => voice.localService !== false);
}

/**
 * The best voice for a language: an exact (case-insensitive) match first, then
 * a prefix match (`en` finds `en-US`, `en-GB` finds `en`), then the browser
 * default voice, then the first voice. Undefined when there are no voices.
 */
export function pickVoice(voices: readonly VoiceLike[], lang: string): VoiceLike | undefined {
  if (voices.length === 0) return undefined;
  const wanted = lang.trim().toLowerCase();
  if (wanted) {
    const exact = voices.find((v) => v.lang.toLowerCase() === wanted);
    if (exact) return exact;
    const base = wanted.split('-')[0];
    const prefix =
      voices.find((v) => v.lang.toLowerCase().startsWith(`${wanted}-`)) ??
      voices.find((v) => base !== undefined && v.lang.toLowerCase().split('-')[0] === base);
    if (prefix) return prefix;
  }
  return voices.find((v) => v.default) ?? voices[0];
}

/** Distinct voice languages, sorted, for the per-side language selects. */
export function voiceLanguages(voices: readonly VoiceLike[]): string[] {
  return [...new Set(voices.map((v) => v.lang).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/**
 * Utterances longer than this are cut off mid-sentence by Chrome (with a
 * network voice, after roughly two hundred characters), so long card text is
 * read in sentence-sized chunks instead of one utterance.
 */
const MAX_SPEECH_CHARS = 180;

/** `text` split into sequential chunks of at most MAX_SPEECH_CHARS, at sentence or word boundaries. */
function speechChunks(text: string): string[] {
  const pieces = text.match(/[^.!?\n]+[.!?]+["'”’)\]]*\s*|[^.!?\n]+\s*|\n+/g) ?? [text];
  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current) chunks.push(current);
    current = '';
  };
  for (const piece of pieces) {
    let rest = piece.trim();
    if (!rest) continue;
    while (rest.length > MAX_SPEECH_CHARS) {
      flush();
      let cut = rest.lastIndexOf(' ', MAX_SPEECH_CHARS);
      if (cut <= 0) cut = MAX_SPEECH_CHARS;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (current && current.length + 1 + rest.length > MAX_SPEECH_CHARS) flush();
    current = current ? `${current} ${rest}` : rest;
  }
  flush();
  return chunks.length > 0 ? chunks : [text];
}

/** Invalidated by every new utterance and every cancel, so a stopped chain never resumes. */
let speechGeneration = 0;
/** The browser has one voice: whoever is speaking hears here that it was taken away. */
let interrupt: (() => void) | undefined;
const takeOver = (next?: () => void) => {
  const previous = interrupt;
  interrupt = next;
  previous?.();
};

/**
 * Speak `text` now, stopping anything already speaking. Returns false (and
 * speaks nothing) where there is no synthesis engine or utterance support.
 * With no voice for `lang` the utterance still carries the language, so the
 * browser picks its own matching voice. Long text is spoken chunk by chunk;
 * `onEnd` fires once, after the last chunk.
 */
export function speakText(
  text: string,
  options: SpeakOptions = {},
  synth: SynthLike | undefined = defaultSynth(),
  makeUtterance: (text: string) => UtteranceLike | undefined = defaultUtterance,
): boolean {
  const clean = text.trim();
  if (!clean || !synth) return false;
  const chunks = speechChunks(clean);
  const first = makeUtterance(chunks[0] as string);
  if (!first) return false;
  let voices: VoiceLike[] = [];
  try {
    voices = synth.getVoices() ?? [];
  } catch {
    voices = [];
  }
  const offline = isOffline();
  const usable = usableVoices(voices, offline);
  const explicit = options.voice;
  const preferred = explicit && (!offline || explicit.localService === true
    || (explicit.localService !== false && !usable.some(voice => voice.localService === true))) ? explicit : undefined;
  // Some engines can speak before reporting voices. Reject only known
  // network-only lists (unless the caller has a compatible explicit voice).
  if (offline && voices.length && !usable.length && !preferred) return false;
  const voice = preferred ?? pickVoice(usable, options.lang || explicit?.lang || '');
  const generation = ++speechGeneration;
  takeOver(options.onInterrupt);
  const end = () => {
    interrupt = undefined;
    options.onEnd?.();
  };
  let index = 0;
  const speakNext = (utterance: UtteranceLike) => {
    utterance.voice = voice ?? null;
    utterance.lang = voice?.lang || (options.lang ?? '').trim();
    utterance.rate = 1;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      if (generation !== speechGeneration) return;
      index += 1;
      if (index >= chunks.length) {
        end();
        return;
      }
      const next = makeUtterance(chunks[index] as string);
      if (!next) {
        end();
        return;
      }
      speakNext(next);
    };
    if (options.onEnd || index < chunks.length - 1) {
      utterance.onend = done;
      utterance.onerror = done;
    }
    if (index === 0) synth.cancel();
    synth.speak(utterance);
  };
  speakNext(first);
  return true;
}

/** Stop any speech, including a chunk chain still to come. Safe to call where there is no engine. */
export function cancelSpeech(synth: SynthLike | undefined = defaultSynth()): void {
  speechGeneration += 1;
  takeOver();
  try {
    synth?.cancel();
  } catch {
    // Nothing to stop.
  }
}

export type SpeechVoices = {
  /** False where the browser has no speech synthesis at all: hide the controls. */
  supported: boolean;
  voices: VoiceLike[];
  /**
   * True once the voice list has settled at least once. Chrome starts with an
   * empty list and fills it on `voiceschanged`; other browsers answer at once.
   * Until it settles the controls stay visible, and after it settles with no
   * voices they hide (see `showSpeechControls`).
   */
  loaded: boolean;
};

/** Whether the speech controls should be on screen for this voice state. */
export const showSpeechControls = ({ supported, voices, loaded }: SpeechVoices): boolean =>
  supported && (!loaded || voices.length > 0);

/** The browser's voices, refreshed when they arrive (`voiceschanged`). */
export function useSpeechVoices(synth: SynthLike | undefined = defaultSynth()): SpeechVoices {
  const [state, setState] = useState<SpeechVoices>(() => {
    if (!synth) return { supported: false, voices: [], loaded: true };
    let voices: VoiceLike[] = [];
    try {
      voices = synth.getVoices() ?? [];
    } catch {
      voices = [];
    }
    // Voices already in hand mean the list has settled; an empty list may
    // still be Chrome warming up, so stay unloaded until `voiceschanged`.
    return { supported: true, voices: usableVoices(voices, isOffline()), loaded: voices.length > 0 };
  });

  useEffect(() => {
    if (!synth) return;
    const refresh = (settled = true) => {
      let voices: VoiceLike[] = [];
      try {
        voices = synth.getVoices() ?? [];
      } catch {
        voices = [];
      }
      const usable = usableVoices(voices, isOffline());
      setState(previous => ({ supported: true, voices: usable, loaded: settled || previous.loaded || voices.length > 0 }));
    };
    // Some empty engines never dispatch voiceschanged. Settle the empty
    // list, but keep listening so genuinely late voices still become usable.
    const timer = setTimeout(() => refresh(), 3_000);
    const onVoicesChanged = () => {
      clearTimeout(timer);
      refresh();
    };
    const onConnection = () => refresh(false);
    synth.addEventListener?.('voiceschanged', onVoicesChanged);
    window.addEventListener('online', onConnection);
    window.addEventListener('offline', onConnection);
    return () => {
      clearTimeout(timer);
      synth.removeEventListener?.('voiceschanged', onVoicesChanged);
      window.removeEventListener('online', onConnection);
      window.removeEventListener('offline', onConnection);
    };
  }, [synth]);

  return state;
}

/** Learner speech choices, kept in this browser only (one browser-storage key). */
export type SpeechPrefs = {
  /** Language for the term side; '' is the browser default. */
  termLang: string;
  /** Language for the definition side; '' is the browser default. */
  definitionLang: string;
  /** Read each card aloud as it appears and on flip. Off by default. */
  autoplay: boolean;
};

export const SPEECH_PREFS_KEY = 'blanklearn:speech:v1';
export const DEFAULT_SPEECH_PREFS: SpeechPrefs = { termLang: '', definitionLang: '', autoplay: false };

/** Stored speech choices, falling back to defaults field by field. */
export function parseSpeechPrefs(raw: string | null): SpeechPrefs {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_SPEECH_PREFS };
  const record = value as Record<string, unknown>;
  const lang = (v: unknown) => (typeof v === 'string' && v.length <= 35 && /^[A-Za-z0-9-]+$/.test(v) ? v : '');
  return {
    termLang: lang(record.termLang),
    definitionLang: lang(record.definitionLang),
    autoplay: record.autoplay === true
  };
}

export function loadSpeechPrefs(): SpeechPrefs {
  try {
    return parseSpeechPrefs(clientStorage.getItem(SPEECH_PREFS_KEY) ?? null);
  } catch {
    return { ...DEFAULT_SPEECH_PREFS };
  }
}

export function saveSpeechPrefs(prefs: SpeechPrefs): void {
  try {
    clientStorage.setItem(SPEECH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage blocked: the choice applies for this visit only.
  }
}

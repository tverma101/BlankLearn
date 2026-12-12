/**
 * Audio clips attached to Ask AI messages, for models that can hear them.
 * Every clip is checked before it is decoded (size, then length read from
 * its metadata), decoded once at 16 kHz, mixed to mono and stored as a
 * 16-bit WAV — about 1.9 MB a minute, the format every audio-capable chat
 * API accepts. Bytes live in the chat media store (chatImages.ts) by id;
 * base64 is built only in the request, at send time.
 */

import { clipLength, type ChatMessage } from './chat';
import type { ProviderId } from './providers';

/** Sample rate clips are stored and sent at: plenty for speech and most study audio. */
export const AUDIO_RATE = 16_000;
/** Longest single clip. */
export const MAX_AUDIO_SECONDS = 300;
/** Longest total audio one message may carry (keeps a request near 13 MB of base64). */
export const MAX_MESSAGE_AUDIO_SECONDS = 300;
/** Refuse a source file larger than this before reading it. */
export const MAX_AUDIO_SOURCE_BYTES = 60 * 1024 * 1024;
/** A file whose length can't be read first must be this small to be decoded at all. */
export const MAX_UNKNOWN_LENGTH_BYTES = 8 * 1024 * 1024;
/** Audio bytes one conversation may hold. */
export const MAX_CHAT_AUDIO_BYTES = 30 * 1024 * 1024;
/** Audio bytes all conversations together may hold. */
export const MAX_TOTAL_AUDIO_BYTES = 120 * 1024 * 1024;
/** Clips older than this many audio-bearing turns are named, not re-sent. */
export const RECENT_AUDIO_TURNS = 1;

const AUDIO_EXT = /\.(mp3|wav|wave|m4a|mp4|aac|ogg|oga|opus|webm|flac|aif|aiff|caf)$/i;

/** Whether a picked or dropped file looks like audio. */
export function isAudioFile(file: { type: string; name?: string }): boolean {
  if (file.type.startsWith('audio/')) return true;
  return !file.type && AUDIO_EXT.test(file.name ?? '');
}

/** Mix channels to one, averaging so loud stereo doesn't clip. */
export function downmix(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const length = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i += 1) out[i]! += channel[i]! / channels.length;
  return out;
}

/** Mono samples (-1..1) as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, rate = AUDIO_RATE): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return out;
}

const tooLong = (name: string, seconds: number) =>
  `“${name}” is ${clipLength(seconds)} long. Clips can be at most ${clipLength(MAX_AUDIO_SECONDS)}; trim it or record a shorter part.`;

/** A clip's length from its metadata, without decoding it. Null when the browser can't tell (some recordings). */
export function probeAudioSeconds(blob: Blob, timeoutMs = 8_000): Promise<number | null> {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof URL.createObjectURL !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    const el = doc.createElement('audio');
    const url = URL.createObjectURL(blob);
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeAttribute('src');
      el.load?.();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    el.preload = 'metadata';
    el.muted = true;
    el.onloadedmetadata = () => finish(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    el.onerror = () => finish(null);
    el.src = url;
  });
}

export type DecodedAudio = { rate: number; channels: Float32Array[] };
export type PreparedAudio = { blob: Blob; seconds: number };

/** Decode at AUDIO_RATE; the browser resamples while decoding, so no full-rate copy is kept. */
async function decodeInBrowser(bytes: ArrayBuffer): Promise<DecodedAudio> {
  const Offline = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Offline) throw new Error('This browser can’t read audio files.');
  const ctx = new Offline(1, 1, AUDIO_RATE);
  const buffer = await ctx.decodeAudioData(bytes);
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c));
  return { rate: buffer.sampleRate, channels };
}

/**
 * Turn one picked, dropped or recorded clip into the stored WAV. `seconds`
 * is the length when the caller already knows it (a recording). Throws
 * with a learner-readable message; nothing is decoded for a file that is
 * too big or too long.
 */
export async function prepareChatAudio(
  blob: Blob,
  name = 'audio',
  options: { seconds?: number; decode?: (bytes: ArrayBuffer) => Promise<DecodedAudio>; probe?: (blob: Blob) => Promise<number | null> } = {}
): Promise<PreparedAudio> {
  if (!isAudioFile({ type: blob.type, name })) throw new Error('Choose an audio file (MP3, WAV, M4A, OGG, WebM or FLAC).');
  if (blob.size === 0) throw new Error(`“${name}” is empty.`);
  if (blob.size > MAX_AUDIO_SOURCE_BYTES) throw new Error(`“${name}” is over ${MAX_AUDIO_SOURCE_BYTES / 1024 / 1024} MB. Trim it or save a shorter part first.`);
  const known = options.seconds ?? (await (options.probe ?? probeAudioSeconds)(blob));
  if (known !== null && known > MAX_AUDIO_SECONDS + 1) throw new Error(tooLong(name, known));
  if (known === null && blob.size > MAX_UNKNOWN_LENGTH_BYTES)
    throw new Error(`This browser can’t tell how long “${name}” is, and it’s large. Save it as MP3 or WAV under ${clipLength(MAX_AUDIO_SECONDS)} first.`);
  let decoded: DecodedAudio;
  try {
    decoded = await (options.decode ?? decodeInBrowser)(await blob.arrayBuffer());
  } catch (err) {
    if (err instanceof Error && /can’t read audio/.test(err.message)) throw err;
    throw new Error(`“${name}” couldn’t be read as audio. Try MP3 or WAV.`);
  }
  const mono = downmix(decoded.channels);
  const seconds = mono.length / decoded.rate;
  if (seconds > MAX_AUDIO_SECONDS + 1) throw new Error(tooLong(name, seconds));
  if (seconds < 0.2) throw new Error(`“${name}” is too short to hear anything.`);
  const wav = encodeWav(mono, decoded.rate);
  return { blob: new Blob([wav], { type: 'audio/wav' }), seconds: Math.round(seconds * 10) / 10 };
}

/** Why the next clip cannot be stored, or null when there is room. */
export function audioRoomProblem(chatBytes: number, totalBytes: number, incomingBytes: number): string | null {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (chatBytes + incomingBytes > MAX_CHAT_AUDIO_BYTES)
    return `This chat already holds ${mb(chatBytes)} of audio (limit ${mb(MAX_CHAT_AUDIO_BYTES)}). Start a new chat or attach a shorter clip.`;
  if (totalBytes + incomingBytes > MAX_TOTAL_AUDIO_BYTES)
    return `Chat audio in this browser is full (${mb(totalBytes)} of ${mb(MAX_TOTAL_AUDIO_BYTES)}). Delete a chat with audio to free space.`;
  return null;
}

/**
 * Whether this model accepts audio input in chat. Known families only:
 * OpenAI's gpt-audio models, every Gemini chat model, Mistral's Voxtral,
 * and those families (plus open omni models) through aggregators. Claude
 * and Grok can't hear audio.
 */
export function supportsAudio(provider: ProviderId, model: string): boolean {
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if (/(embed|tts\b|-tts|realtime|transcribe|image-gen|native-audio-dialog|live)/.test(m)) return false;
  switch (provider) {
    case 'openai':
      return /^(gpt-audio|gpt-4o(-mini)?-audio)/.test(m);
    case 'gemini':
      return /^gemini-/.test(m);
    case 'mistral':
      return /voxtral/.test(m);
    case 'anthropic':
    case 'xai':
    case 'deepseek':
    case 'cerebras':
    case 'cohere':
    case 'groq':
      return false;
    default:
      return /gemini|gpt-audio|gpt-4o(-mini)?-audio|openai-audio|voxtral|omni|phi-4-multimodal|gemma-3n/.test(m);
  }
}

/** Which stored clips travel with this request: those in the latest RECENT_AUDIO_TURNS audio-bearing turns. */
export function audioIdsToSend(recent: readonly ChatMessage[]): Set<string> {
  const ids = new Set<string>();
  let taken = 0;
  for (let i = recent.length - 1; i >= 0 && taken < RECENT_AUDIO_TURNS; i -= 1) {
    const refs = recent[i]?.audio ?? [];
    if (!refs.length) continue;
    taken += 1;
    for (const ref of refs) ids.add(ref.id);
  }
  return ids;
}

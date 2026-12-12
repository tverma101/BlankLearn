/**
 * Sources beyond text (issue #294): what each chosen model can take —
 * pictures (photos and scanned-PDF pages), audio (recordings and files),
 * and a YouTube video link — decided in this one place before anything
 * is sent. Image and audio predicates live with their media preparation
 * (chatImages.ts, chatAudio.ts); video links only native Gemini and
 * Gemini models routed through an aggregator accept, because the
 * OpenAI-compatible wire here sends them as a `video_url` part.
 *
 * Nothing in this module fetches a URL or stores bytes: a browser cannot
 * fetch YouTube captions, so an unsupported model is refused plainly and
 * the learner is told to paste a transcript instead.
 */

import { supportsAudio } from './chatAudio';
import { supportsImages } from './chatImages';
import type { AiReference } from './references';
import type { AgentTurn, ChatImagePart, ProviderId } from './providers';

export type SourceKind = 'image' | 'audio' | 'video-url';

export type ModelSourceCapabilities = { image: boolean; audio: boolean; videoUrl: boolean };

const KIND_ORDER: readonly SourceKind[] = ['image', 'audio', 'video-url'];

/**
 * Whether this model accepts a YouTube link as a `video_url` / Gemini
 * `fileData` part. Only Gemini-family models do; OpenAI, Anthropic and
 * the other direct presets refuse here, before any request is built.
 */
export function supportsVideoUrl(provider: ProviderId, model: string): boolean {
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if (/(embed|whisper|tts\b|-tts|realtime|transcribe|image-gen|native-audio-dialog|live)/.test(m)) return false;
  switch (provider) {
    case 'gemini':
      return /^gemini-/.test(m);
    case 'openai':
    case 'anthropic':
    case 'xai':
    case 'mistral':
    case 'deepseek':
    case 'groq':
    case 'cerebras':
    case 'cohere':
    case 'together':
    case 'fireworks':
    case 'cloudflare':
    case 'pollinations':
      return false;
    default:
      // Aggregators and the learner's own server, when they route a Gemini model.
      return /(^|[/-])gemini-/.test(m);
  }
}

/** The one capability table every send path checks: images, audio, video link. */
export function modelCapabilities(provider: ProviderId, model: string): ModelSourceCapabilities {
  return {
    image: supportsImages(provider, model),
    audio: supportsAudio(provider, model),
    videoUrl: supportsVideoUrl(provider, model)
  };
}

/** Whether these references carry that kind of media (a scanned PDF's pages count as images). */
export function referenceSourceKinds(references: readonly AiReference[]): SourceKind[] {
  const found = new Set<SourceKind>();
  for (const r of references) {
    if (r.images?.length) found.add('image');
    if (r.audio?.length) found.add('audio');
    if (r.videoUrl) found.add('video-url');
  }
  return KIND_ORDER.filter((k) => found.has(k));
}

/**
 * The plain refusal for the first source kind this model cannot take, or
 * null when it can take them all. Callers show it and send nothing.
 */
export function sourceRejection(provider: ProviderId, model: string, kinds: readonly SourceKind[]): string | null {
  if (!kinds.length) return null;
  const caps = modelCapabilities(provider, model);
  const name = model.trim() || 'This model';
  for (const kind of KIND_ORDER) {
    if (!kinds.includes(kind) || caps[kind === 'image' ? 'image' : kind === 'audio' ? 'audio' : 'videoUrl']) continue;
    switch (kind) {
      case 'image':
        return `${name} can’t take pictures, so nothing was sent. Pick a model that accepts images (for example a GPT-4o, Claude, Gemini or vision model), or attach the text instead.`;
      case 'audio':
        return `${name} can’t hear audio, so nothing was sent. Pick an audio model (Gemini, OpenAI’s gpt-audio or Mistral’s Voxtral), or paste a transcript instead.`;
      case 'video-url':
        return `${name} can’t take a YouTube link, so nothing was sent. Pick a Gemini model, or paste the video’s transcript instead — BlankLearn can’t fetch captions in the browser.`;
    }
  }
  return null;
}

/** A short version of the refusal for the picker's inline warning, or null when supported. */
export function sourceWarning(provider: ProviderId, model: string, kind: SourceKind): string | null {
  return sourceRejection(provider, model, [kind]);
}

export type TurnMedia = { images: ChatImagePart[]; audio: ChatImagePart[]; videoUrls: string[] };

/** Every media part these references will send, in chip order. */
export function turnMediaOf(references: readonly AiReference[]): TurnMedia {
  const images: ChatImagePart[] = [];
  const audio: ChatImagePart[] = [];
  const videoUrls: string[] = [];
  for (const r of references) {
    if (r.images) images.push(...r.images);
    if (r.audio) audio.push(...r.audio);
    if (r.videoUrl && !videoUrls.includes(r.videoUrl)) videoUrls.push(r.videoUrl);
  }
  return { images, audio, videoUrls };
}

export function hasTurnMedia(media: TurnMedia): boolean {
  return media.images.length > 0 || media.audio.length > 0 || media.videoUrls.length > 0;
}

/** These parts on the last user turn (merged with any it already carries); other turns untouched. */
export function withTurnMedia(turns: readonly AgentTurn[], media: TurnMedia): AgentTurn[] {
  if (!hasTurnMedia(media)) return [...turns];
  const out = [...turns];
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const turn = out[i]!;
    if (turn.role !== 'user' || 'toolCalls' in turn) continue;
    out[i] = {
      ...turn,
      ...(media.images.length ? { images: [...(turn.images ?? []), ...media.images] } : {}),
      ...(media.audio.length ? { audio: [...(turn.audio ?? []), ...media.audio] } : {}),
      ...(media.videoUrls.length ? { videoUrls: [...(turn.videoUrls ?? []), ...media.videoUrls] } : {})
    };
    return out;
  }
  return out;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,}$/;

/** The video id in a youtube.com or youtu.be link, or null when the text is not one. */
export function youTubeId(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > 300) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\.|^music\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return YOUTUBE_ID.test(id) ? id : null;
  }
  if (host !== 'youtube.com') return null;
  if (url.pathname === '/watch') {
    const id = url.searchParams.get('v') ?? '';
    return YOUTUBE_ID.test(id) ? id : null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && YOUTUBE_ID.test(parts[1] ?? '')) return parts[1]!;
  return null;
}

/** Whether the text is a YouTube link a video-capable model can be given. */
export function isYouTubeUrl(raw: string): boolean {
  return youTubeId(raw) !== null;
}

/**
 * The link in its standard form (https://www.youtube.com/watch?v=<id>), so a
 * pasted "youtu.be/…", "m.youtube.com/…" or a link without https:// reaches
 * the model as an address it can open. The raw text when it is not a link.
 */
export function youTubeLink(raw: string): string {
  const id = youTubeId(raw);
  return id ? `https://www.youtube.com/watch?v=${id}` : raw.trim();
}

/** What Ask AI sends when the learner attaches a source with no words of their own. */
export const MEDIA_ASK_PROMPT =
  'Make study material from the attached source in one go: save a transcript as an editable note (for audio or video), then save study notes, a set of flashcards and a saved quiz from it, and link to each one.';

/** A transcript as an editable note's Markdown: one heading, then the words as heard. */
export function transcriptNoteMarkdown(title: string, transcript: string): string {
  const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Transcript';
  const body = transcript.replace(/\r\n?/g, '\n').trim();
  return body ? `# ${cleanTitle} — transcript\n\n${body}\n` : `# ${cleanTitle} — transcript\n`;
}

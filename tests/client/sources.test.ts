// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  isYouTubeUrl,
  MEDIA_ASK_PROMPT,
  modelCapabilities,
  referenceSourceKinds,
  sourceRejection,
  supportsVideoUrl,
  transcriptNoteMarkdown,
  turnMediaOf,
  withTurnMedia,
  youTubeLink
} from '../../src/client/ai/sources';
import {
  addReference,
  referenceBlock,
  referenceFromAudio,
  referenceFromFile,
  referenceFromPhoto,
  referenceFromScannedPdf,
  referenceFromVideoLink,
  referenceLabel,
  MAX_REFERENCE_BYTES,
  type AiReference
} from '../../src/client/ai/references';
import { blobToChatPart } from '../../src/client/ai/chatImages';
import { createPrompt, makeJsonSchema, parseCreate, parseMakeReply } from '../../src/client/ai/create';
import type { AgentTurn, ChatImagePart } from '../../src/client/ai/providers';

const part: ChatImagePart = { mime: 'image/png', data: 'aGVsbG8=' };
const clip: ChatImagePart = { mime: 'audio/wav', data: 'UklGRg==' };
const photo = (name = 'cells.png') => referenceFromPhoto(name, [part], 5);
const audio = () => referenceFromAudio('lecture.wav', [clip], 6, 12);
const video = () => referenceFromVideoLink('https://www.youtube.com/watch?v=abc123XYZ_-');

describe('the one capability table (issue #294)', () => {
  it('says what each preset model can take: pictures, audio, video link', () => {
    expect(modelCapabilities('gemini', 'gemini-2.5-flash')).toEqual({ image: true, audio: true, videoUrl: true });
    expect(modelCapabilities('openai', 'gpt-4o-mini')).toEqual({ image: true, audio: false, videoUrl: false });
    expect(modelCapabilities('openai', 'gpt-4o-audio-preview')).toEqual({ image: true, audio: true, videoUrl: false });
    expect(modelCapabilities('anthropic', 'claude-sonnet-4-5')).toEqual({ image: true, audio: false, videoUrl: false });
    expect(modelCapabilities('mistral', 'voxtral-mini-2507')).toEqual({ image: false, audio: true, videoUrl: false });
    expect(modelCapabilities('custom', 'llama3-8b-text')).toEqual({ image: false, audio: false, videoUrl: false });
  });

  it('accepts a video link only for Gemini models, native or routed', () => {
    expect(supportsVideoUrl('gemini', 'gemini-2.5-flash')).toBe(true);
    expect(supportsVideoUrl('gemini', 'gemini-embedding-001')).toBe(false);
    expect(supportsVideoUrl('openrouter', 'google/gemini-2.5-flash')).toBe(true);
    expect(supportsVideoUrl('custom', 'my-gemini-2.5-server')).toBe(true);
    expect(supportsVideoUrl('openai', 'gpt-4o')).toBe(false);
    expect(supportsVideoUrl('anthropic', 'claude-sonnet-4-5')).toBe(false);
    expect(supportsVideoUrl('custom', 'llama3')).toBe(false);
    expect(supportsVideoUrl('custom', '')).toBe(false);
  });

  it('refuses before sending, plainly, naming the model and the way around it', () => {
    expect(sourceRejection('openai', 'gpt-4o-mini', [])).toBeNull();
    expect(sourceRejection('openai', 'gpt-4o-mini', ['image'])).toBeNull();
    expect(sourceRejection('openai', 'gpt-4o-mini', ['audio'])).toMatch(/gpt-4o-mini can’t hear audio, so nothing was sent/);
    expect(sourceRejection('anthropic', 'claude-sonnet-4-5', ['video-url'])).toMatch(/can’t take a YouTube link/);
    expect(sourceRejection('anthropic', 'claude-sonnet-4-5', ['video-url'])).toMatch(/paste the video’s transcript instead/);
    expect(sourceRejection('custom', 'llama3-8b-text', ['image'])).toMatch(/can’t take pictures, so nothing was sent/);
    // The first unsupported kind in table order is the one named.
    expect(sourceRejection('custom', 'llama3-8b-text', ['video-url', 'audio', 'image'])).toMatch(/can’t take pictures/);
    expect(sourceRejection('gemini', 'gemini-2.5-flash', ['image', 'audio', 'video-url'])).toBeNull();
  });
});

describe('media references', () => {
  it('tells the kinds present, in table order, without double counting a scan', () => {
    const refs = [video(), audio(), referenceFromScannedPdf('scan.pdf', [part, part], 10)];
    expect(referenceSourceKinds(refs)).toEqual(['image', 'audio', 'video-url']);
    expect(referenceSourceKinds([referenceFromFile('a.pdf', 'text')])).toEqual([]);
  });

  it('flattens parts for the wire and dedupes a repeated video link', () => {
    const media = turnMediaOf([photo(), audio(), video(), video()]);
    expect(media.images).toEqual([part]);
    expect(media.audio).toEqual([clip]);
    expect(media.videoUrls).toEqual(['https://www.youtube.com/watch?v=abc123XYZ_-']);
  });

  it('puts the parts on the last user turn only', () => {
    const turns: AgentTurn[] = [
      { role: 'user', content: 'before' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'now', images: [part] }
    ];
    const out = withTurnMedia(turns, { images: [], audio: [], videoUrls: ['https://youtu.be/abc123XYZ_-'] });
    expect(out[2]).toMatchObject({ content: 'now', images: [part], videoUrls: ['https://youtu.be/abc123XYZ_-'] });
    expect(out[0]).toEqual(turns[0]);
    expect(withTurnMedia(turns, { images: [], audio: [], videoUrls: [] })).toEqual(turns);
  });

  it('names media in the prompt without ever printing its bytes', () => {
    const block = referenceBlock([photo(), audio(), video()]);
    expect(block).toContain('[Photo attached: cells.png');
    expect(block).toContain('[Audio attached: lecture.wav, 0:12');
    expect(block).toContain('[YouTube video attached:');
    expect(block).not.toContain('aGVsbG8=');
    expect(block).not.toContain('data:');
  });

  it('labels chips by kind and keeps a stable identity per source', () => {
    expect(referenceLabel(photo())).toBe('Photo: cells.png');
    expect(referenceLabel(audio())).toBe('Audio: lecture.wav');
    expect(referenceLabel(video())).toMatch(/^YouTube:/);
    expect(referenceFromVideoLink(' https://youtu.be/abc123XYZ_- ').id).toBe(referenceFromVideoLink('https://youtu.be/abc123XYZ_-').id);
    expect(photo().id).toBe(photo().id);
  });

  it('does not count media bytes against the combined text cap', () => {
    const bigText = 'x'.repeat(MAX_REFERENCE_BYTES - 10);
    const textRef = referenceFromFile('notes.md', bigText);
    const withText = addReference([], textRef);
    expect(withText.ok).toBe(true);
    if (!withText.ok) return;
    const bigPhoto = referenceFromPhoto('huge.png', [part], 8 * 1024 * 1024);
    expect(addReference(withText.references, bigPhoto).ok).toBe(true);
    const overText = referenceFromFile('more.md', 'y'.repeat(100));
    expect(addReference(withText.references, overText)).toMatchObject({ ok: false });
  });
});

describe('YouTube links', () => {
  it('accepts watch, short, shorts and embed links, and little else', () => {
    for (const ok of [
      'https://www.youtube.com/watch?v=abc123XYZ_-&t=42',
      'https://youtu.be/abc123XYZ_-?si=x',
      'https://www.youtube.com/shorts/abc123XYZ_-',
      'youtube.com/watch?v=abc123XYZ_-',
      'https://music.youtube.com/watch?v=abc123XYZ_-'
    ])
      expect(isYouTubeUrl(ok), ok).toBe(true);
    for (const bad of ['', 'https://vimeo.com/123456', 'https://www.youtube.com/watch', 'not a link', 'https://www.youtube.com/@channel'])
      expect(isYouTubeUrl(bad), bad).toBe(false);
  });
});

describe('transcripts become editable notes', () => {
  it('formats one heading over the words as heard', () => {
    expect(transcriptNoteMarkdown('Lecture 3', '  Hello\nworld  ')).toBe('# Lecture 3 — transcript\n\nHello\nworld\n');
    expect(transcriptNoteMarkdown('Lecture\n3', '')).toBe('# Lecture 3 — transcript\n');
  });

  it('lifts a Markdown transcript block out of the study notes', () => {
    const parsed = parseMakeReply(
      '```transcript\nMitochondria makes ATP.\n```\n\n# Cells\n\nStudy notes here.\n\n```cards\nMitochondria | makes ATP\n```\n'
    );
    expect(parsed.transcript).toBe('Mitochondria makes ATP.');
    expect(parsed.notes).toContain('Study notes here.');
    expect(parsed.notes).not.toContain('transcript');
    expect(parsed.cards).toEqual([{ term: 'Mitochondria', definition: 'makes ATP' }]);
  });

  it('reads a transcript string from a structured reply', () => {
    const parsed = parseMakeReply(JSON.stringify({ notes: '# Cells', transcript: 'Spoken words.', cards: [], quiz: null }));
    expect(parsed.transcript).toBe('Spoken words.');
    expect(parsed.notes).toBe('# Cells');
  });

  it('asks for the transcript only when an audio or video source is attached', () => {
    const refs: AiReference[] = [audio()];
    expect(createPrompt({ count: 20, topic: '', parts: ['notes'], references: refs }, 'json')).toContain('"transcript" string');
    expect(createPrompt({ count: 20, topic: '', parts: ['notes'], references: refs }, 'markdown')).toContain('```transcript block');
    expect(createPrompt({ count: 20, topic: '', parts: ['notes'] }, 'json')).not.toContain('transcript');
    const schema = makeJsonSchema(['notes'], { transcript: true }).schema as { properties: object; required: string[] };
    expect(schema.required).toContain('transcript');
    expect(makeJsonSchema(['notes']).schema).not.toHaveProperty('transcript');
  });

  it('gives Ask AI one-go words for a source attached without a question', () => {
    expect(MEDIA_ASK_PROMPT).toMatch(/transcript as an editable note/);
    expect(MEDIA_ASK_PROMPT).toMatch(/flashcards and a saved quiz/);
  });
});

describe('saved creations never carry media bytes', () => {
  it('strips turn media when a creation is read back', () => {
    const saved = parseCreate(
      JSON.stringify({
        turns: [{ role: 'user', content: 'hi', images: [part], audio: [clip], videoUrls: ['https://youtu.be/abc123XYZ_-'] }]
      })
    );
    expect(saved?.turns).toEqual([{ role: 'user', content: 'hi' }]);
  });
});

describe('image preparation', () => {
  it('turns bytes into a send-ready part without losing them', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 250])], { type: 'image/png' });
    const built = await blobToChatPart(blob);
    expect(built.mime).toBe('image/png');
    expect([...Uint8Array.from(atob(built.data), (c) => c.charCodeAt(0))]).toEqual([1, 2, 3, 250]);
  });
});

describe('YouTube links in standard form', () => {
  it('turns short, mobile and scheme-less links into a watch address', () => {
    expect(youTubeLink('youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(youTubeLink(' https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42 ')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(youTubeLink('youtube.com/shorts/dQw4w9WgXcQ')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });
});

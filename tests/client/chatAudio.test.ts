import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIO_RATE,
  MAX_AUDIO_SECONDS,
  MAX_CHAT_AUDIO_BYTES,
  audioIdsToSend,
  audioRoomProblem,
  downmix,
  encodeWav,
  isAudioFile,
  prepareChatAudio,
  supportsAudio
} from '../../src/client/ai/chatAudio';
import { chatAudioUsage, chatImageUsage, clearAllChatImages, deleteChatImages, getChatImagePart, putChatAudio, putChatImage } from '../../src/client/ai/chatImages';
import { buildRequest, parseModelList } from '../../src/client/ai/providers';
import { clipLength, historyTurns, parseAudioRefs, type ChatMessage } from '../../src/client/ai/chat';
import { newConversationId, parseConversations } from '../../src/client/ai/conversations';

const tone = (seconds: number, rate = AUDIO_RATE) => {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i += 1) out[i] = Math.sin((i / rate) * 2 * Math.PI * 440) * 0.5;
  return out;
};
const fileOf = (type: string, size = 1000) => new Blob([new Uint8Array(size)], { type });

describe('WAV encoding', () => {
  it('writes a 16 kHz mono 16-bit PCM header and clamps samples', () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2, -2]));
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect(text(0)).toBe('RIFF');
    expect(text(8)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(10);
    expect(wav.length).toBe(54);
    expect([1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true))).toEqual([32767, -32768, 32767, -32768]);
  });

  it('averages channels so stereo never clips', () => {
    expect([...downmix([new Float32Array([1, 0.5]), new Float32Array([1, -0.5])])]).toEqual([1, 0]);
    const mono = new Float32Array([0.25]);
    expect(downmix([mono])).toBe(mono);
  });
});

describe('preparing a clip', () => {
  const decodeTo = (seconds: number, channels = 2) => async () => ({ rate: AUDIO_RATE, channels: Array.from({ length: channels }, () => tone(seconds)) });

  it('decodes, mixes to mono and stores about 32 KB a second', async () => {
    const out = await prepareChatAudio(fileOf('audio/mpeg'), 'lecture.mp3', { probe: async () => 10, decode: decodeTo(10) });
    expect(out.seconds).toBe(10);
    expect(out.blob.type).toBe('audio/wav');
    expect(out.blob.size).toBe(44 + 10 * AUDIO_RATE * 2);
  });

  it('refuses a long clip from its metadata, before decoding anything', async () => {
    let decoded = false;
    await expect(
      prepareChatAudio(fileOf('audio/mpeg'), 'podcast.mp3', {
        probe: async () => 3600,
        decode: async () => {
          decoded = true;
          return { rate: AUDIO_RATE, channels: [tone(1)] };
        }
      })
    ).rejects.toThrow(/1:00:00|60:00.*at most 5:00/);
    expect(decoded).toBe(false);
  });

  it('refuses a huge file before reading it, and a large one whose length is unknown', async () => {
    const huge = { type: 'audio/wav', size: 61 * 1024 * 1024 } as Blob;
    await expect(prepareChatAudio(huge, 'big.wav')).rejects.toThrow(/over 60 MB/);
    await expect(prepareChatAudio(fileOf('audio/webm', 9 * 1024 * 1024), 'rec.webm', { probe: async () => null, decode: decodeTo(1) })).rejects.toThrow(
      /can’t tell how long/
    );
    // Small with unknown length: decoded, then the decoded length is checked.
    await expect(prepareChatAudio(fileOf('audio/webm'), 'rec.webm', { probe: async () => null, decode: decodeTo(MAX_AUDIO_SECONDS + 5, 1) })).rejects.toThrow(
      /at most 5:00/
    );
  });

  it('refuses non-audio, empty, silent-short and unreadable files with plain messages', async () => {
    await expect(prepareChatAudio(fileOf('text/plain'), 'notes.txt')).rejects.toThrow(/Choose an audio file/);
    await expect(prepareChatAudio(new Blob([], { type: 'audio/wav' }), 'x.wav')).rejects.toThrow(/empty/);
    await expect(prepareChatAudio(fileOf('audio/wav'), 'blip.wav', { seconds: 0.1, decode: decodeTo(0.1) })).rejects.toThrow(/too short/);
    await expect(
      prepareChatAudio(fileOf('audio/wav'), 'broken.wav', {
        seconds: 3,
        decode: async () => {
          throw new DOMException('Unable to decode');
        }
      })
    ).rejects.toThrow(/couldn’t be read as audio/);
  });

  it('recognises audio by type, or by extension when the type is missing', () => {
    expect(isAudioFile({ type: 'audio/x-m4a', name: 'a.m4a' })).toBe(true);
    expect(isAudioFile({ type: '', name: 'Voice memo.M4A' })).toBe(true);
    expect(isAudioFile({ type: '', name: 'photo.png' })).toBe(false);
    expect(isAudioFile({ type: 'video/mp4', name: 'talk.mp4' })).toBe(false);
  });
});

describe('which models hear audio', () => {
  it('knows the audio families and refuses text-only and speech-output models', () => {
    expect(supportsAudio('openai', 'gpt-audio')).toBe(true);
    expect(supportsAudio('openai', 'gpt-4o-mini-audio-preview')).toBe(true);
    expect(supportsAudio('openai', 'gpt-4o')).toBe(false);
    expect(supportsAudio('openai', 'gpt-4o-realtime-preview')).toBe(false);
    expect(supportsAudio('openai', 'gpt-4o-mini-tts')).toBe(false);
    expect(supportsAudio('gemini', 'gemini-2.5-flash')).toBe(true);
    expect(supportsAudio('gemini', 'gemini-2.5-flash-preview-tts')).toBe(false);
    expect(supportsAudio('mistral', 'voxtral-small-latest')).toBe(true);
    expect(supportsAudio('mistral', 'voxtral-mini-transcribe-2507')).toBe(false);
    expect(supportsAudio('mistral', 'mistral-large-latest')).toBe(false);
    expect(supportsAudio('anthropic', 'claude-sonnet-4-5')).toBe(false);
    expect(supportsAudio('xai', 'grok-4')).toBe(false);
    expect(supportsAudio('openrouter', 'google/gemini-2.5-flash')).toBe(true);
    expect(supportsAudio('openrouter', 'mistralai/voxtral-small-24b-2507')).toBe(true);
    expect(supportsAudio('openrouter', 'anthropic/claude-sonnet-4.5')).toBe(false);
    expect(supportsAudio('custom', 'qwen2.5-omni-7b')).toBe(true);
    expect(supportsAudio('custom', 'llama3-8b')).toBe(false);
  });

  it('keeps OpenAI’s audio chat models in the model list, but not realtime or speech ones', () => {
    const ids = parseModelList('openai', {
      data: ['gpt-audio', 'gpt-4o-audio-preview', 'gpt-4o-realtime-preview', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-4o-transcribe', 'gpt-4o'].map((id) => ({ id }))
    }).map((m) => m.id);
    expect(ids).toEqual(['gpt-4o', 'gpt-4o-audio-preview', 'gpt-audio']);
  });
});

describe('sending clips', () => {
  const clip = { mime: 'audio/wav', data: 'UklGRg==' };
  const reqFor = (provider: string, turns: unknown) => {
    const req = buildRequest({ provider: provider as never, apiKey: 'key', model: 'm', system: 's', messages: turns as never });
    return JSON.stringify(JSON.parse(req.init.body));
  };

  it('uses input_audio for OpenAI-style APIs and inlineData for Gemini; Claude never gets audio', () => {
    for (const provider of ['openai', 'openrouter', 'mistral']) {
      expect(reqFor(provider, [{ role: 'user', content: 'what is said?', audio: [clip] }])).toContain('{"type":"input_audio","input_audio":{"data":"UklGRg==","format":"wav"}}');
    }
    expect(reqFor('gemini', [{ role: 'user', content: 'hi', audio: [clip] }])).toContain('{"inlineData":{"mimeType":"audio/wav","data":"UklGRg=="}}');
    const claude = reqFor('anthropic', [{ role: 'user', content: 'hi', audio: [clip] }]);
    expect(claude).not.toContain('UklGRg==');
    expect(claude).toContain('hi');
  });

  const ref = (id: string, seconds = 42) => ({ id, name: `${id}.mp3`, mime: 'audio/wav' as const, bytes: 100, seconds });
  const msgs: ChatMessage[] = [
    { role: 'user', content: 'first', at: 1, audio: [ref('aud00001')] },
    { role: 'assistant', content: 'It says hello.', at: 2 },
    { role: 'user', content: '', at: 3, audio: [ref('aud00002', 65)] }
  ];

  it('re-sends only the latest audio turn and names older clips', () => {
    expect([...audioIdsToSend(msgs)]).toEqual(['aud00002']);
    const turns = historyTurns(msgs, new Map([['aud00002', clip]]));
    expect(turns[0]!.audio).toBeUndefined();
    expect(turns[0]!.content).toMatch(/Audio clip attached earlier: aud00001\.mp3, 0:42 .*not re-sent/);
    expect(turns[2]!.audio).toEqual([clip]);
    // A clip sent with no words still tells the model what to do.
    expect(turns[2]!.content).toMatch(/^\[Audio clip attached: aud00002\.mp3, 1:05 — listen to it/);
  });

  it('keeps clip references through a reload and drops malformed ones', () => {
    expect(parseAudioRefs([ref('aud00001'), { id: 'x', mime: 'audio/wav' }, { ...ref('aud00003'), mime: 'audio/mpeg' }])).toEqual([ref('aud00001')]);
    const id = newConversationId(1_700_000_000_000, () => 0.5);
    const [saved] = parseConversations(
      JSON.stringify([{ id, title: 't', createdAt: 1, updatedAt: 1, messages: [{ role: 'user', content: 'hi', at: 1, audio: [ref('aud00001'), 'junk'] }] }])
    );
    expect(saved?.messages[0]?.audio).toEqual([ref('aud00001')]);
  });

  it('formats clip lengths', () => {
    expect(clipLength(0)).toBe('0:00');
    expect(clipLength(65.4)).toBe('1:05');
    expect(clipLength(300)).toBe('5:00');
  });
});

describe('the audio budget', () => {
  beforeEach(async () => {
    await clearAllChatImages();
  });

  it('counts audio apart from pictures, frees it with the chat and sends it as base64 WAV', async () => {
    const wav = new Blob([encodeWav(tone(1))], { type: 'audio/wav' });
    const a = await putChatAudio({ conversationId: 'c1', name: 'clip.mp3' }, { blob: wav, seconds: 1 });
    await putChatImage({ conversationId: 'c1', name: 'p.png' }, { blob: new Blob([new Uint8Array(10)], { type: 'image/png' }), mime: 'image/png', width: 1, height: 1 });
    expect(a).toMatchObject({ name: 'clip.mp3', mime: 'audio/wav', seconds: 1, bytes: wav.size });
    expect((await chatAudioUsage('c1')).chatBytes).toBe(wav.size);
    expect((await chatImageUsage('c1')).chatBytes).toBe(10);
    const part = await getChatImagePart(a.id);
    expect(part?.mime).toBe('audio/wav');
    expect(atob(part!.data).slice(0, 4)).toBe('RIFF');
    await deleteChatImages('c1');
    expect((await chatAudioUsage('c1')).count).toBe(0);
  });

  it('explains a full chat or browser', () => {
    expect(audioRoomProblem(MAX_CHAT_AUDIO_BYTES - 10, 0, 100)).toMatch(/This chat already holds/);
    expect(audioRoomProblem(0, 120 * 1024 * 1024, 100)).toMatch(/Chat audio in this browser is full/);
    expect(audioRoomProblem(0, 0, 100)).toBeNull();
  });
});

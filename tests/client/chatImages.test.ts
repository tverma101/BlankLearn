import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_CHAT_IMAGE_BYTES,
  MAX_PIXELS,
  chatImageUsage,
  clearAllChatImages,
  deleteChatImages,
  getChatImage,
  getChatImagePart,
  imageIdsToSend,
  imageRoomProblem,
  mentionsImage,
  prepareChatImage,
  pruneChatImages,
  putChatImage,
  sniffImageSize,
  supportsImages
} from '../../src/client/ai/chatImages';
import { buildRequest } from '../../src/client/ai/providers';
import { historyTurns, parseImageRefs, type ChatMessage } from '../../src/client/ai/chat';

function pngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return b;
}

function jpegHeader(width: number, height: number): Uint8Array {
  // SOI, APP0 segment, SOF0 segment.
  const b = new Uint8Array(2 + 4 + 16 + 9);
  let at = 0;
  b[at++] = 0xff; b[at++] = 0xd8;
  b[at++] = 0xff; b[at++] = 0xe0; b[at++] = 0x00; b[at++] = 0x10;
  at += 14;
  b[at++] = 0xff; b[at++] = 0xc0; b[at++] = 0x00; b[at++] = 0x11; // length 17
  b[at++] = 0x08; // precision
  b[at++] = (height >> 8) & 0xff; b[at++] = height & 0xff;
  b[at++] = (width >> 8) & 0xff; b[at++] = width & 0xff;
  return b;
}

function webpHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  const put = (s: string, at: number) => { for (let i = 0; i < s.length; i += 1) b[at + i] = s.charCodeAt(i); };
  put('RIFF', 0); put('WEBP', 8); put('VP8X', 12);
  const w = width - 1;
  const h = height - 1;
  b[24] = w & 0xff; b[25] = (w >> 8) & 0xff; b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff; b[28] = (h >> 8) & 0xff; b[29] = (h >> 16) & 0xff;
  return b;
}

describe('header sniffing reads size before any decode', () => {
  it('reads PNG, JPEG and WebP sizes', () => {
    expect(sniffImageSize(pngHeader(640, 480))).toEqual({ width: 640, height: 480 });
    expect(sniffImageSize(jpegHeader(1024, 768))).toEqual({ width: 1024, height: 768 });
    expect(sniffImageSize(webpHeader(800, 600))).toEqual({ width: 800, height: 600 });
    expect(sniffImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('refuses absurd pixel counts from the header', async () => {
    const huge = new Blob([pngHeader(30_000, 30_000)], { type: 'image/png' });
    await expect(prepareChatImage(huge, 'huge.png')).rejects.toThrow(/megapixels/);
    expect(30_000 * 30_000).toBeGreaterThan(MAX_PIXELS);
  });

  it('refuses oversize files and non-pictures before decoding', async () => {
    await expect(prepareChatImage(new Blob(['hello'], { type: 'text/plain' }), 'x.txt')).rejects.toThrow(/image file/);
    await expect(prepareChatImage(new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg')).rejects.toThrow(/SVG/);
  });

  it('keeps a small picture whole where no canvas decode exists', async () => {
    const blob = new Blob([pngHeader(320, 200)], { type: 'image/png' });
    const prepared = await prepareChatImage(blob, 'small.png');
    expect(prepared.mime).toBe('image/png');
    expect(prepared.width).toBe(320);
    expect(prepared.height).toBe(200);
  });
});

describe('budgets are honest', () => {
  it('names the per-chat and total limits', () => {
    expect(imageRoomProblem(0, 0, 1000)).toBeNull();
    expect(imageRoomProblem(MAX_CHAT_IMAGE_BYTES, 0, 1000)).toMatch(/This chat already holds/);
    expect(imageRoomProblem(0, 100 * 1024 * 1024, 1000)).toMatch(/are full/);
  });

  it('stores bytes once by id and frees them with the chat', async () => {
    await clearAllChatImages();
    const prepared = await prepareChatImage(new Blob([pngHeader(10, 10)], { type: 'image/png' }), 'dot.png');
    const ref = await putChatImage({ conversationId: 'chat1', name: 'dot.png' }, prepared);
    expect(ref.id).toMatch(/^[a-z0-9]{6,24}$/);
    const part = await getChatImagePart(ref.id);
    expect(part?.mime).toBe('image/png');
    expect(part?.data.length).toBeGreaterThan(0);
    expect((await chatImageUsage('chat1')).chatBytes).toBe(ref.bytes);
    await deleteChatImages('chat1');
    expect(await getChatImagePart(ref.id)).toBeNull();
    expect((await chatImageUsage('chat1')).totalBytes).toBe(0);
  });

  it('prunes only the media of conversations a restore no longer has (#382)', async () => {
    await clearAllChatImages();
    const prepared = await prepareChatImage(new Blob([pngHeader(10, 10)], { type: 'image/png' }), 'dot.png');
    const kept = await putChatImage({ conversationId: 'chat1', name: 'kept.png' }, prepared);
    const orphan = await putChatImage({ conversationId: 'chat2', name: 'orphan.png' }, prepared);
    await pruneChatImages(new Set(['chat1']));
    expect(await getChatImage(kept.id)).not.toBeNull();
    expect(await getChatImage(orphan.id)).toBeNull();
    // Null frees everything, like Delete everything.
    await pruneChatImages(null);
    expect(await getChatImage(kept.id)).toBeNull();
  });
});

const pictured = (at: number, id: string): ChatMessage => ({
  role: 'user',
  content: `look ${at}`,
  at,
  images: [{ id, name: `p${at}.png`, mime: 'image/png', bytes: 10, width: 5, height: 5 }]
});

describe('which pictures are sent', () => {
  const all = [pictured(1, 'img00001'), pictured(2, 'img00002'), pictured(3, 'img00003'), pictured(4, 'img00004'), pictured(5, 'img00005')];

  it('sends only the most recent few image turns', () => {
    const ids = imageIdsToSend(all, all, 'what is this?');
    expect([...ids].sort()).toEqual(['img00003', 'img00004', 'img00005']);
  });

  it('resends the latest picture when the learner mentions it', () => {
    const recent = all.slice(4); // older ones summarized away
    const ids = imageIdsToSend(recent, all, 'what did the diagram I sent show again?');
    expect(ids.has('img00005')).toBe(true);
  });

  it('spots picture mentions', () => {
    expect(mentionsImage('explain this screenshot')).toBe(true);
    expect(mentionsImage('what is photosynthesis?')).toBe(false);
  });

  it('names older pictures in text instead of resending bytes', () => {
    const turns = historyTurns(all.slice(0, 2), new Map());
    expect(turns[0]!.content).toContain('[Image attached earlier: p1.png (id img00001)');
    expect(turns[0]!.images).toBeUndefined();
    const withData = historyTurns(all.slice(0, 1), new Map([['img00001', { mime: 'image/png', data: 'AA==' }]]));
    expect(withData[0]!.images).toEqual([{ mime: 'image/png', data: 'AA==' }]);
  });

  it('checks saved references one by one', () => {
    expect(parseImageRefs([{ id: 'img00001', name: 'a.png', mime: 'image/png', bytes: 5, width: 1, height: 1 }, { id: 'bad id!', name: 'x', mime: 'image/png' }, { id: 'img00002', name: 'y', mime: 'text/html' }])).toEqual([
      { id: 'img00001', name: 'a.png', mime: 'image/png', bytes: 5, width: 1, height: 1 }
    ]);
    expect(parseImageRefs('nope')).toBeUndefined();
  });
});

describe('vision support and wire formats', () => {
  it('knows the main vision families and refuses text-only ones', () => {
    expect(supportsImages('openai', 'gpt-4o-mini')).toBe(true);
    expect(supportsImages('openai', 'gpt-3.5-turbo')).toBe(false);
    expect(supportsImages('anthropic', 'claude-sonnet-4-5')).toBe(true);
    expect(supportsImages('anthropic', 'claude-2')).toBe(false);
    expect(supportsImages('gemini', 'gemini-2.5-flash')).toBe(true);
    expect(supportsImages('custom', 'qwen2.5-vl-7b')).toBe(true);
    expect(supportsImages('custom', 'llama3-8b-text')).toBe(false);
    expect(supportsImages('openai', 'text-embedding-3-small')).toBe(false);
  });

  const img = { mime: 'image/png', data: 'AA==' };
  const reqFor = (provider: string, turns: unknown) => {
    const req = buildRequest({ provider: provider as never, apiKey: 'key', model: 'm', system: 's', messages: turns as never });
    return JSON.parse(req.init.body) as Record<string, unknown>;
  };

  it('puts pictures in each provider’s image format', () => {
    const openai = reqFor('openai', [{ role: 'user', content: 'hi', images: [img] }]);
    expect(JSON.stringify(openai)).toContain('"image_url"');
    expect(JSON.stringify(openai)).toContain('data:image/png;base64,AA==');

    const anthropic = reqFor('anthropic', [{ role: 'user', content: 'hi', images: [img] }]);
    expect(JSON.stringify(anthropic)).toContain('"media_type":"image/png"');

    const gemini = reqFor('gemini', [{ role: 'user', content: 'hi', images: [img] }]);
    expect(JSON.stringify(gemini)).toContain('"inlineData"');

    const plain = reqFor('openai', [{ role: 'user', content: 'hi' }]);
    expect(JSON.stringify(plain)).not.toContain('image_url');
  });
});

beforeEach(async () => {
  await clearAllChatImages();
});

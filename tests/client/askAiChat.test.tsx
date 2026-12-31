// @vitest-environment jsdom
/** The chat around the reply: thinking, long chats, cut-off replies, editing and asking again. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pictureStore from '../../src/client/ai/chatImages';
import * as audioPrep from '../../src/client/ai/chatAudio';
import Assistant from '../../src/client/components/Assistant';
import type { EditorSet } from '../../src/client/components/CardEditor';
import type { AppTools } from '../../src/client/ai/actions';
import type { ChatMessage, ChatAudioRef } from '../../src/client/ai/chat';
import { CONVERSATIONS_KEY, loadConversations } from '../../src/client/ai/conversations';
import { newConnection, pickModel, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';

const KEY = 'sk-test-abcdef1234567890';
const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
const delta = (d: unknown, finish?: string) => data({ choices: [{ index: 0, delta: d, ...(finish ? { finish_reason: finish } : {}) }] });

/** A reply whose chunks the test sends one at a time. */
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) }), { status: 200 });
  return {
    response,
    send: (chunk: string) => act(async () => controller.enqueue(new TextEncoder().encode(chunk))),
    end: () => act(async () => controller.close()),
    drop: () => act(async () => controller.error(new TypeError('Network error'))),
    /** What a browser does to the body when the request is aborted. */
    abort: () => act(async () => controller.error(new DOMException('Aborted', 'AbortError')))
  };
}
const whole = (...chunks: string[]) => new Response(chunks.join('') + 'data: [DONE]\n\n', { status: 200 });
const say = (text: string) => whole(delta({ content: text }), delta({}, 'stop'));

function installAi(replies: Array<() => Response>) {
  const sent: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_: unknown, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return (replies.shift() ?? (() => say('(no more replies)')))();
    })
  );
  return sent;
}

function open(tools?: AppTools, opts: { sets?: EditorSet[]; layout?: 'page' | 'dock' } = {}) {
  setApiKey('openai', KEY);
  const conn = pickModel(newConnection('openai', []), 'gpt-4.1-mini');
  const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
  const none = () => {};
  render(
    <Assistant
      sets={opts.sets ?? []}
      layout={opts.layout ?? 'page'}
      contextSetId={null}
      ai={ai}
      onAiChange={none}
      onManage={none}
      onPrivacy={none}
      onCreateSet={none}
      onAddCards={none}
      onClose={none}
      request={null}
      confirmSaves={false}
      {...(tools ? { tools } : {})}
    />
  );
}
async function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send' })));
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const saved = () => loadConversations()[0]!;
/** A saved chat of `count` messages of about `tokens` tokens each. */
function seed(count: number, tokens: number, extra: object = {}) {
  const messages: ChatMessage[] = Array.from({ length: count }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i + 1} `.padEnd(tokens * 4, 'x'), at: 1_000 + i }));
  localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify([{ id: 'long', title: 'Long', createdAt: 1, updatedAt: 2, messages, ...extra }]));
}

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Markdown reply examples', () => {
  it('preserves quoted code and makes exact item links while the reply is still streaming', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open(undefined, { sets: [{ id: 'mxxlxcw91oktpjn', title: 'Cells', sourceMarkdown: '# Cells' }] });
    await ask('Show an example while streaming.');
    await reply.send(delta({ content: '> ```sh\n> echo `mxxlxcw91oktpjn`\n> ```\n\nSaved as `mxxlxcw91oktpjn`.' }));
    await waitFor(() => expect(document.querySelector('pre code')?.textContent).toBe('echo `mxxlxcw91oktpjn`'));
    expect(screen.getByRole('link', { name: 'Cells' }).getAttribute('href')).toBe('#/set/mxxlxcw91oktpjn');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    await reply.end();
  });

  it('preserves mixed-newline text and code when resolving a finished reply', async () => {
    const code = 'echo `mxxlxcw91oktpjn`';
    installAi([() => say(`> \`\`\`sh\r> ${code}\r> \`\`\`\r\n\r\nSaved as \`mxxlxcw91oktpjn\`.\r\n\nUntouched prose.`)]);
    open(undefined, { sets: [{ id: 'mxxlxcw91oktpjn', title: 'Cells', sourceMarkdown: '# Cells' }] });
    await ask('Show quoted code and an item.');
    await waitFor(() => expect(document.querySelector('pre code')?.textContent).toBe(code));
    expect(screen.getByRole('link', { name: 'Cells' }).getAttribute('href')).toBe('#/set/mxxlxcw91oktpjn');
    expect(screen.getByText('Untouched prose.')).toBeTruthy();
  });

  it('copies literal code in a quoted example and links saved items afterward', async () => {
    const code = 'echo `mxxlxcw91oktpjn`';
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      installAi([() => say(`> \`\`\`sh\n> ${code}\n> \`\`\`\n\nSaved as \`mxxlxcw91oktpjn\`.`)]);
      open(undefined, { sets: [{ id: 'mxxlxcw91oktpjn', title: 'Cells', sourceMarkdown: '# Cells' }] });
      await ask('Show a quoted code example.');
      await waitFor(() => expect(document.querySelector('pre code')?.textContent).toBe(code));
      expect(screen.getByRole('link', { name: 'Cells' }).getAttribute('href')).toBe('#/set/mxxlxcw91oktpjn');
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('preserves the literal source of a nested Markdown fence', async () => {
    const example = '```sh\necho `mxxlxcw91oktpjn`\n```';
    installAi([() => say(`\`\`\`\`markdown\n${example}\n\`\`\`\`\n\nSaved as \`mxxlxcw91oktpjn\`.`)]);
    open(undefined, { sets: [{ id: 'mxxlxcw91oktpjn', title: 'Cells', sourceMarkdown: '# Cells' }] });
    await ask('Show me a Markdown example.');
    await waitFor(() => expect(document.querySelector('pre code')?.textContent).toBe(example));
    expect(screen.getByRole('link', { name: 'Cells' }).getAttribute('href')).toBe('#/set/mxxlxcw91oktpjn');
  });
});

describe('streamed rendering', () => {
  it('coalesces chunks that arrive within the render gap and shows the latest text after it', async () => {
    vi.useFakeTimers();
    try {
      const reply = stream();
      installAi([() => reply.response]);
      open();
      await ask('Stream a long reply.');
      await reply.send(delta({ content: 'First' }));
      expect(screen.getByText('First')).toBeTruthy();
      await reply.send(delta({ content: ' second' }));
      await reply.send(delta({ content: ' third' }));
      expect(screen.queryByText('First second third')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      expect(screen.getByText('First second third')).toBeTruthy();
      await reply.end();
      expect(screen.getByText('First second third')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('empty replies', () => {
  it('shows an error instead of saving an "(empty reply)" placeholder message', async () => {
    installAi([() => whole(delta({}, 'stop'))]);
    open();
    await ask('What is ATP?');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('empty reply');
    await waitFor(() => expect(saved().messages.map((m) => m.role)).toEqual(['user']));
  });
});

describe('thinking', () => {
  it('shows while it streams, folds when the answer starts, and stays with the reply', async () => {
    const reply = stream();
    const sent = installAi([() => reply.response, () => say('More.')]);
    open();
    await ask('What is ATP?');
    await reply.send(delta({ reasoning: 'The learner asks about energy.' }));
    // While it streams the chat shows one pill saying it is thinking, with
    // the latest line of thought faintly under it; the sheet holds the whole
    // reasoning, folded behind its own one-line toggle until tapped.
    const pill = screen.getByRole('button', { name: /^Thinking… \d+s/ });
    expect(document.querySelector('.worklog-preview')?.textContent).toBe('The learner asks about energy.');
    fireEvent.click(pill);
    const thinkingToggle = within(screen.getByRole('dialog', { name: 'Activity' })).getByRole('button', { name: 'Thinking…' });
    expect(thinkingToggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.worklog-thinking-text')).toBeNull();
    fireEvent.click(thinkingToggle);
    expect(document.querySelector('.worklog-thinking-text')?.textContent).toBe('The learner asks about energy.');
    await reply.send(delta({ content: 'Energy currency.' }));
    await reply.end();

    // Finished, the sheet the learner was reading stays open on the reply,
    // with the reasoning folded again; closing it leaves one summary line.
    const line = await screen.findByRole('button', { name: /^Worked for/ });
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeTruthy();
    expect(screen.queryByText('The learner asks about energy.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close activity' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(line);
    fireEvent.click(screen.getByRole('button', { name: /^Thought$/ }));
    expect(screen.getByText('The learner asks about energy.')).toBeTruthy();
    // The model's name isn't repeated under every reply.
    expect(document.querySelector('.chat-model')).toBeNull();
    expect(saved().messages[1]!.thinking!.text).toBe('The learner asks about energy.');

    // It is never part of the next question.
    await ask('And ADP?');
    await screen.findByText('More.');
    expect(JSON.stringify(sent[1])).not.toContain('asks about energy');
  });

  it('closing before any answer leaves the question as Stop does', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open();
    await ask('What is ATP?');
    cleanup();
    expect(saved().messages.map((m) => m.role)).toEqual(['user']);
  });

  it('is kept when the learner stops before an answer', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open();
    await ask('What is ATP?');
    await reply.send(delta({ reasoning: 'Let me see.' }));
    await press('Stop');
    await reply.abort();
    expect(await screen.findByRole('button', { name: /^Worked for/ })).toBeTruthy();
    expect(saved().messages[1]!.content).toBe('*(stopped)*');
  });
});

describe('long chats', () => {
  it('sends everything while it fits', async () => {
    seed(60, 50);
    const sent = installAi([() => say('Fine.')]);
    open();
    await ask('Next?');
    await screen.findByText('Fine.');
    expect(sent).toHaveLength(1);
    expect(sent[0].messages).toHaveLength(62);
  });

  it('summarizes the older part once, then sends the summary and the newer messages', async () => {
    seed(60, 1_000);
    const sent = installAi([() => say('- Studying cells'), () => say('Fine.'), () => say('Good.')]);
    open();
    await ask('Next?');
    await screen.findByText('Fine.');
    expect(sent).toHaveLength(2);
    expect(sent[0].tools).toBeUndefined();
    expect(sent[0].messages.at(-1).content).toContain('Learner: m1 ');
    expect(sent[1].messages[0].content).toContain('<summary>\n- Studying cells\n</summary>');
    expect(sent[1].messages[1]).toMatchObject({ role: 'user' });
    expect(sent[1].messages.length).toBeLessThan(25);
    expect(sent[1].messages.at(-1).content).toBe('Next?');
    // The learner still has every message, and can see what the AI was given.
    expect(saved().messages).toHaveLength(62);
    expect(screen.getByText('Messages above were summarized for the AI')).toBeTruthy();

    await ask('And then?');
    await screen.findByText('Good.');
    expect(sent).toHaveLength(3);
    expect(sent[2].messages[0].content).toContain('- Studying cells');
  });

  it('still answers from the newest messages when the summary fails', async () => {
    seed(60, 1_000);
    const sent = installAi([() => whole(), () => say('Fine.')]);
    open();
    await ask('Next?');
    await screen.findByText('Fine.');
    expect(sent[1].messages.length).toBeLessThan(25);
    expect(saved().summary).toBeUndefined();
    expect(screen.getByText("Couldn't summarize the earlier messages, so this reply only saw the latest ones.")).toBeTruthy();
  });

  it('shortens and tries again when the provider says the chat is too long', async () => {
    seed(20, 100);
    const refuse = () => new Response(JSON.stringify({ error: { message: "This model's maximum context length is 2000 tokens." } }), { status: 400 });
    const sent = installAi([refuse, () => say('- Short'), () => say('Fine.')]);
    open();
    await ask('Next?');
    await screen.findByText('Fine.');
    expect(sent).toHaveLength(3);
    expect(sent[2].messages.length).toBeLessThan(sent[0].messages.length);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops the summary when an edit goes back before its end', async () => {
    seed(2, 10, { summary: { text: 'Old news', through: 1_001 } });
    const sent = installAi([() => say('Fresh.')]);
    open();
    await press('Edit');
    await ask('Something else');
    await screen.findByText('Fresh.');
    expect(JSON.stringify(sent[0])).not.toContain('Old news');
    expect(saved().summary).toBeUndefined();
  });
});

describe('changing a question or reply', () => {
  it('offers Continue when a reply ran out of room', async () => {
    const sent = installAi([() => whole(delta({ content: 'A cell is' }), delta({}, 'length')), () => say('a unit of life.')]);
    open();
    await ask('What is a cell?');
    expect(await screen.findByText(/ran out of room/)).toBeTruthy();
    expect(saved().messages[1]!.cut).toBe(true);
    await press('Continue');
    await screen.findByText('a unit of life.');
    expect(sent[1].messages.at(-1).content).toBe('Continue exactly where you stopped.');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('asks again in place of the last reply', async () => {
    const sent = installAi([() => say('First.'), () => say('Second.')]);
    open();
    await ask('Hi');
    await screen.findByText('First.');
    await press('Try again');
    await screen.findByText('Second.');
    expect(screen.queryByText('First.')).toBeNull();
    expect(sent[1].messages).toEqual(sent[0].messages);
  });

  it('try again keeps the shown text and chips of a message sent with a suggested prompt', async () => {
    installAi([() => say('Second.')]);
    const hidden = 'HIDDEN-PROMPT-BODY\n\ntyped words';
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([
        {
          id: 'one',
          title: 'One',
          createdAt: 1,
          updatedAt: 2,
          messages: [
            { role: 'user', content: hidden, at: 1000, display: { text: 'typed words', chips: ['Suggested prompt: Label'] } },
            { role: 'assistant', content: 'First.', at: 1001 }
          ]
        }
      ])
    );
    open();
    const before = document.querySelector('.chat-msg.is-user');
    expect(before?.textContent).toContain('typed words');
    expect(before?.textContent).not.toContain('HIDDEN-PROMPT-BODY');
    await press('Try again');
    await screen.findByText('Second.');
    const row = document.querySelector('.chat-msg.is-user');
    expect(row?.textContent).toContain('typed words');
    expect(row?.textContent).toContain('Suggested prompt: Label');
    expect(row?.textContent).not.toContain('HIDDEN-PROMPT-BODY');
  });

  it('rewords the last question, and changes nothing until it is sent', async () => {
    const sent = installAi([() => say('About cells.'), () => say('About atoms.')]);
    open();
    await ask('What is a cell?');
    await screen.findByText('About cells.');
    await press('Edit');
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('What is a cell?');
    await press('Stop editing your question');
    expect(screen.getByText('About cells.')).toBeTruthy();
    await press('Edit');
    await ask('What is an atom?');
    await screen.findByText('About atoms.');
    expect(screen.queryByText('About cells.')).toBeNull();
    expect(sent[1].messages.map((m: { content: string }) => m.content).slice(1)).toEqual(['What is an atom?']);
    expect(saved().messages).toHaveLength(2);
  });

  it('keeps every reply to a question and flips between them', async () => {
    const sent = installAi([() => say('First.'), () => say('Second.'), () => say('Third.')]);
    open();
    await ask('Hi');
    await screen.findByText('First.');
    expect(screen.queryByRole('group', { name: /^Version/ })).toBeNull();
    await press('Try again');
    await screen.findByText('Second.');
    expect(screen.getByRole('group', { name: 'Version 2 of 2' })).toBeTruthy();
    await press('Earlier version');
    expect(screen.getByText('First.')).toBeTruthy();
    expect(screen.queryByText('Second.')).toBeNull();
    // Focus stays on the switcher, on the side that still works.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Later version' }));
    // Only what is on screen goes to the model.
    await ask('And?');
    await screen.findByText('Third.');
    expect(sent[2].messages.map((m: { content: string }) => m.content).slice(1)).toEqual(['Hi', 'First.', 'And?']);
    cleanup();
    open();
    await press('Later version');
    expect(screen.getByText('Second.')).toBeTruthy();
    expect(screen.queryByText('Third.')).toBeNull();
  });

  it('edits any question, and keeps the chat that followed the old one', async () => {
    const sent = installAi([() => say('About cells.'), () => say('About atoms.'), () => say('About tissue.')]);
    open();
    await ask('What is a cell?');
    await screen.findByText('About cells.');
    await ask('And an atom?');
    await screen.findByText('About atoms.');
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!));
    await ask('What is tissue?');
    await screen.findByText('About tissue.');
    expect(sent[2].messages.map((m: { content: string }) => m.content).slice(1)).toEqual(['What is tissue?']);
    expect(screen.queryByText('About atoms.')).toBeNull();
    await press('Earlier version');
    expect(document.querySelector('.chat-msg.is-user')!.textContent).toBe('What is a cell?');
    expect(screen.getByText('About atoms.')).toBeTruthy();
  });

  it('edits a question with its picture, and never deletes the one the earlier version shows', async () => {
    const images = [{ id: 'picture01', name: 'leaf.png', mime: 'image/png', bytes: 4, width: 1, height: 1 }];
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([{ id: 'one', title: 'One', createdAt: 1, updatedAt: 2, messages: [{ role: 'user', content: 'What leaf?', at: 1000, images }, { role: 'assistant', content: 'Oak.', at: 1001 }] }])
    );
    const drop = vi.spyOn(pictureStore, 'deleteChatImage').mockResolvedValue(undefined);
    try {
      installAi([() => say('Maple.'), () => say('Birch.')]);
      open();
      await press('Edit');
      expect(screen.getByRole('list', { name: 'Pictures attached' })).toBeTruthy();
      await press('Stop editing your question');
      expect(screen.queryByRole('list', { name: 'Pictures attached' })).toBeNull();
      await press('Edit');
      await ask('Which tree?');
      await screen.findByText('Maple.');
      expect(saved().messages[0]!.images).toEqual(images);
      await press('Edit');
      await press('Remove leaf.png');
      await ask('Any tree?');
      await screen.findByText('Birch.');
      expect(saved().messages[0]!.images).toBeUndefined();
      expect(drop).not.toHaveBeenCalled();
    } finally {
      drop.mockRestore();
    }
  });

  it('leaves what is typed in the box when a button asks', async () => {
    const sent = installAi([() => whole(delta({ content: 'A cell is\n\n```choices\n["Quiz me", "Go on"]\n```' }), delta({}, 'length')), () => say('alive.\n\n```choices\n["Quiz me", "Go on"]\n```'), () => say('Question 1.'), () => say('Question 2.')]);
    open();
    await ask('What is a cell?');
    await screen.findByText(/ran out of room/);
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'My next question' } });
    await press('Continue');
    await screen.findByText('alive.');
    expect(box.value).toBe('My next question');
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: /Quiz me/ }).at(-1)!));
    await screen.findByText('Question 1.');
    expect(box.value).toBe('My next question');
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: 'Try again' }).at(-1)!));
    await screen.findByText('Question 2.');
    expect(box.value).toBe('My next question');
    expect(sent.slice(1).map((body) => body.messages.at(-1).content)).toEqual(['Continue exactly where you stopped.', 'Quiz me', 'Quiz me']);
  });

  it('puts a question being edited away when a tile is pressed', async () => {
    installAi([() => say('Question 1.')]);
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([{ id: 'one', title: 'One', createdAt: 1, updatedAt: 2, messages: [
        { role: 'user', content: 'What is a cell?', at: 1000, images: [{ id: 'picture01', name: 'leaf.png', mime: 'image/png', bytes: 4, width: 1, height: 1 }] },
        { role: 'assistant', content: 'A cell.\n\n```choices\n["Quiz me", "Go on"]\n```', at: 1001 }
      ] }])
    );
    open();
    await press('Edit');
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(box.value).toBe('What is a cell?');
    expect(screen.getByRole('button', { name: 'Remove leaf.png' })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Quiz me/ })));
    await screen.findByText('Question 1.');
    expect(box.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Remove leaf.png' })).toBeNull();
    expect(screen.getByText('What is a cell?')).toBeTruthy();
  });

  it('gets the earlier reply back after a new one fails', async () => {
    installAi([() => say('First.'), () => new Response('{}', { status: 400 })]);
    open();
    await ask('Hi');
    await screen.findByText('First.');
    await press('Try again');
    await screen.findByRole('alert');
    expect(screen.queryByText('First.')).toBeNull();
    await press('Earlier version');
    expect(screen.getByText('First.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers neither after a reply that saved something, until it is undone', async () => {
    const at = 1_000;
    const action = { id: 'a1', tool: 'create_set', write: true, state: 'done', summary: 'Saved', detail: '' };
    const chat = (undone: boolean) =>
      localStorage.setItem(
        CONVERSATIONS_KEY,
        JSON.stringify([{ id: 'one', title: 'One', createdAt: 1, updatedAt: 2, messages: [{ role: 'user', content: 'Make a set', at }, { role: 'assistant', content: 'Saved.', at: at + 1, actions: [{ ...action, undone }] }] }])
      );
    chat(false);
    open();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    cleanup();
    chat(true);
    open();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('while a reply runs', () => {
  it('sends a waiting message when the reply is done, and leaves the box alone', async () => {
    const reply = stream();
    const sent = installAi([() => reply.response, () => say('Five cards.')]);
    open();
    await ask('Explain leaves');
    await reply.send(delta({ content: 'First, light' }));
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Now make cards' } });
    await act(async () => void fireEvent.keyDown(box, { key: 'Enter' }));
    expect(box.value).toBe('');
    expect(within(screen.getByRole('list', { name: 'Sends after this reply' })).getByText('Now make cards')).toBeTruthy();
    expect(sent).toHaveLength(1);
    fireEvent.change(box, { target: { value: 'half a thought' } });
    await reply.send(delta({}, 'stop'));
    await reply.end();
    await screen.findByText('Five cards.');
    expect(sent[1].messages.at(-1).content).toBe('Now make cards');
    expect(screen.queryByRole('list', { name: 'Sends after this reply' })).toBeNull();
    expect(box.value).toBe('half a thought');
  });

  it('drops a waiting message, and gives one back on Stop, with Continue for the reply', async () => {
    const reply = stream();
    const sent = installAi([() => reply.response, () => say('is absorbed.')]);
    open();
    await ask('Explain leaves');
    await reply.send(delta({ content: 'First, light' }));
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    for (const text of ['One', 'Two']) {
      fireEvent.change(box, { target: { value: text } });
      await press('Send next');
    }
    await press('Don’t send “One”');
    await press('Stop');
    await reply.abort();
    expect(await screen.findByText('Stopped')).toBeTruthy();
    expect(box.value).toBe('Two');
    expect(sent).toHaveLength(1);
    fireEvent.change(box, { target: { value: '' } });
    await press('Continue');
    await screen.findByText('is absorbed.');
    expect(sent[1].messages.at(-1).content).toBe('Continue exactly where you stopped.');
  });

  it('keeps the keyboard in the chat after its own buttons go away, so Esc still closes the panel', async () => {
    const reply = stream();
    installAi([() => reply.response, () => say('More.'), () => say('Again.')]);
    open(undefined, { layout: 'dock' });
    const box = screen.getByLabelText('Message');
    const click = (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      return act(async () => void fireEvent.click(button));
    };
    fireEvent.change(box, { target: { value: 'Explain leaves' } });
    await click('Send');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.change(box, { target: { value: 'Next one' } });
    await click('Send next');
    expect(document.activeElement).toBe(box);
    await click('Don’t send “Next one”');
    expect(document.activeElement).toBe(box);
    await reply.send(delta({ content: 'First' }));
    await click('Stop');
    await reply.abort();
    await click('Continue');
    await screen.findByText('More.');
    expect(document.activeElement).toBe(box);
    await act(async () => {
      const again = screen.getAllByRole('button', { name: 'Try again' }).at(-1)!;
      again.focus();
      fireEvent.click(again);
    });
    await screen.findByText('Again.');
    expect(document.activeElement).toBe(box);
  });

  it('does not line up an empty box', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open();
    await ask('Explain leaves');
    await reply.send(delta({ content: 'First' }));
    await act(async () => void fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' }));
    expect(screen.queryByRole('button', { name: 'Send next' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Sends after this reply' })).toBeNull();
    await reply.end();
  });

  it('puts a waiting message back in the box when the chat closes', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open();
    await ask('Explain leaves');
    await reply.send(delta({ content: 'First' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Later' } });
    await press('Send next');
    cleanup();
    open();
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(box.value).toBe('Later');
    fireEvent.change(box, { target: { value: '' } });
  });
});

it('reads a reply aloud and stops', async () => {
  const spoken: Array<{ text: string; onend: (() => void) | null }> = [];
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { getVoices: () => [{ lang: 'en-US', localService: true }], speak: (u: (typeof spoken)[number]) => spoken.push(u), cancel });
  vi.stubGlobal('SpeechSynthesisUtterance', class { onend = null; constructor(public text: string) {} });
  installAi([() => say('**Leaves** are green.')]);
  open();
  await ask('Hi');
  await screen.findByText('Leaves');
  await press('Listen');
  expect(spoken[0]!.text).toBe('Leaves are green.');
  await press('Stop listening');
  expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
  await press('Listen');
  await act(async () => spoken.at(-1)!.onend?.());
  expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
});

it('follows the reply until the learner scrolls up', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const reply = stream();
  installAi([() => reply.response]);
  open();
  expect(scroll).not.toHaveBeenCalled();
  await ask('Hi');
  scroll.mockClear();
  await reply.send(delta({ content: 'One' }));
  expect(scroll).toHaveBeenCalled();
  const log = document.querySelector('.as-log')!;
  Object.defineProperty(log, 'scrollHeight', { value: 1_000, configurable: true });
  Object.defineProperty(log, 'clientHeight', { value: 300, configurable: true });
  log.scrollTop = 640;
  fireEvent.scroll(log);
  log.scrollTop = 100;
  fireEvent.scroll(log);
  scroll.mockClear();
  await reply.send(delta({ content: ' two' }));
  await waitFor(() => expect(screen.getByText('One two')).toBeTruthy());
  expect(scroll).not.toHaveBeenCalled();
  await reply.end();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe('attached materials', () => {
  it('does not attach a picture prepared for the previous chat to a new chat', async () => {
    seed(2, 2);
    installAi([]);
    const prepared = { blob: new Blob(['test'], { type: 'image/png' }), mime: 'image/png', width: 1, height: 1 };
    let finish!: (value: pictureStore.PreparedImage) => void;
    const prepare = vi.spyOn(pictureStore, 'prepareChatImage').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const usage = vi.spyOn(pictureStore, 'chatImageUsage').mockResolvedValue({ chatBytes: 0, totalBytes: 0, count: 0 });
    const put = vi.spyOn(pictureStore, 'putChatImage').mockResolvedValue({ id: 'sample', name: 'old.png', mime: 'image/png', bytes: 4, width: 1, height: 1 });
    try {
      open();
      fireEvent.change(document.querySelector('input[type=file][accept="image/*,audio/*"]')!, { target: { files: [new File(['test'], 'old.png', { type: 'image/png' })] } });
      await waitFor(() => expect(prepare).toHaveBeenCalled());
      await press('New chat');
      await act(async () => finish(prepared));
      expect(screen.queryByRole('button', { name: 'Remove old.png' })).toBeNull();
      expect(put).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore(); usage.mockRestore(); put.mockRestore();
    }
  });

  it('discards a late audio storage result after switching chats', async () => {
    seed(2, 2);
    installAi([]);
    const prepared = { blob: new Blob(['test'], { type: 'audio/wav' }), seconds: 1 };
    const ref: ChatAudioRef = { id: 'sample', name: 'old.wav', mime: 'audio/wav', bytes: 4, seconds: 1 };
    let finish!: (value: ChatAudioRef) => void;
    const prepare = vi.spyOn(audioPrep, 'prepareChatAudio').mockResolvedValue(prepared);
    const usage = vi.spyOn(pictureStore, 'chatAudioUsage').mockResolvedValue({ chatBytes: 0, totalBytes: 0, count: 0 });
    const put = vi.spyOn(pictureStore, 'putChatAudio').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const remove = vi.spyOn(pictureStore, 'deleteChatImage').mockResolvedValue(undefined);
    try {
      open();
      fireEvent.change(document.querySelector('input[type=file][accept="image/*,audio/*"]')!, { target: { files: [new File(['test'], 'old.wav', { type: 'audio/wav' })] } });
      await waitFor(() => expect(put).toHaveBeenCalled());
      expect(put.mock.calls[0]![0].conversationId).toBe('long');
      await press('New chat');
      const readingAfterSwitch = screen.queryByText('Reading the clip…');
      await act(async () => finish(ref));
      expect(screen.queryByRole('button', { name: 'Remove old.wav' })).toBeNull();
      expect(readingAfterSwitch).toBeNull();
      expect(remove).toHaveBeenCalledWith(ref.id);
    } finally {
      prepare.mockRestore(); usage.mockRestore(); put.mockRestore(); remove.mockRestore();
    }
  });

  it('discards a recording started in one chat when opening another', async () => {
    seed(2, 2);
    installAi([]);
    const release = vi.fn();
    class FakeRecorder {
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['recording'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: release }] }) } });
    const prepare = vi.spyOn(audioPrep, 'prepareChatAudio').mockResolvedValue({ blob: new Blob(['recording'], { type: 'audio/wav' }), seconds: 1 });
    const usage = vi.spyOn(pictureStore, 'chatAudioUsage').mockResolvedValue({ chatBytes: 0, totalBytes: 0, count: 0 });
    const put = vi.spyOn(pictureStore, 'putChatAudio').mockResolvedValue({ id: 'sample', name: 'recorded.wav', mime: 'audio/wav', bytes: 9, seconds: 1 });
    try {
      open();
      await press('Record audio');
      await screen.findByRole('group', { name: 'Recording' });
      await press('New chat');
      const stop = screen.queryByRole('button', { name: 'Stop and attach' });
      // If the old recorder is still visible, the learner can attach it to
      // the wrong conversation by pressing its ordinary Stop button.
      if (stop) await press('Stop and attach');
      await act(async () => {});
      expect(put).not.toHaveBeenCalled();
      expect(stop).toBeNull();
      expect(release).toHaveBeenCalledTimes(1);
      await press('Record audio');
      await screen.findByRole('group', { name: 'Recording' });
      await press('Stop and attach');
      await screen.findByRole('button', { name: 'Remove recorded.wav' });
      expect(put).toHaveBeenCalledTimes(1);
      expect(put.mock.calls[0]![0].conversationId).not.toBe('long');
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      prepare.mockRestore(); usage.mockRestore(); put.mockRestore();
    }
  });

  it('keeps attached references when the dock opens as the full page', () => {
    const sets: EditorSet[] = [{ id: 'set1', title: 'Cells', sourceMarkdown: '# Cells\n\n- **A**: a' }];
    installAi([]);
    open(undefined, { sets, layout: 'dock' });
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cells/ }));
    expect(screen.getByText('Set: Cells')).toBeTruthy();
    cleanup();
    open(undefined, { sets, layout: 'page' });
    expect(screen.getByText('Set: Cells')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove reference Cells' }));
  });

  it('a quick-make with only a reference attached does not tell the model nothing is attached', async () => {
    const sets: EditorSet[] = [{ id: 'set1', title: 'Cells', sourceMarkdown: '# Cells\n\n- **A**: a' }];
    const sent = installAi([() => say('Done.')]);
    open(undefined, { sets });
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cells/ }));
    fireEvent.click(within(screen.getByRole('list', { name: 'Start with' })).getByRole('button', { name: 'Flashcards' }));
    await screen.findByText('Done.');
    const lastUser = [...sent[0].messages].reverse().find((m: { role: string }) => m.role === 'user');
    expect(lastUser.content).toContain('Make 20 flashcards');
    expect(lastUser.content).not.toContain('No topic or material is attached yet');
  });

  it('Esc closes the materials picker without closing the dock', () => {
    const sets: EditorSet[] = [{ id: 'set1', title: 'Cells', sourceMarkdown: '# Cells\n\n- **A**: a' }];
    open(undefined, { sets, layout: 'dock' });
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.keyDown(screen.getByRole('checkbox', { name: /Cells/ }), { key: 'Escape' });
    expect(screen.queryByRole('checkbox', { name: /Cells/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Ask AI' })).toBeTruthy();
  });

  it('Esc closes the dock history drawer without closing the dock', () => {
    open(undefined, { layout: 'dock' });
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const item = document.querySelector('.as-history-open');
    expect(item).toBeTruthy();
    fireEvent.keyDown(item!, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Ask AI' })).toBeTruthy();
    expect(document.querySelector('.as-history-open')).toBeNull();
  });
});

// D5: the body ends with no finish reason and no [DONE], but text arrived.
describe('unterminated replies (D5)', () => {
  it('shows the reply with a may-be-cut-off note instead of an error', async () => {
    const cut = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(delta({ content: 'Energy is the currency.' })));
            c.close();
          }
        }),
        { status: 200 }
      );
    installAi([cut]);
    open();
    await ask('What is ATP?');
    expect(await screen.findByText('Energy is the currency.')).toBeTruthy();
    expect(await screen.findByText(/server ended this reply without saying it was finished/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saved().messages[1]!.content).toContain('The server ended this reply without saying it was finished, so it may be cut off.');
  });
});

describe('interrupted connections', () => {
  it('keeps partial text marked incomplete even when the chat is reopened', async () => {
    const reply = stream();
    const sent = installAi([() => reply.response]);
    open();
    await ask('What is ATP?');
    await reply.send(delta({ content: 'Energy is stored in' }));
    await reply.drop();
    expect((await screen.findByRole('alert')).textContent).toContain('Connection dropped mid-reply.');
    expect(screen.getByText('Energy is stored in')).toBeTruthy();
    expect(screen.getByText('(Reply incomplete.)')).toBeTruthy();
    expect(sent).toHaveLength(1);
    cleanup();
    open();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Energy is stored in')).toBeTruthy();
    expect(screen.getByText('(Reply incomplete.)')).toBeTruthy();
  });

  it('keeps a finished reply complete when the connection drops after the finish event', async () => {
    const reply = stream();
    installAi([() => reply.response]);
    open();
    await ask('What is ATP?');
    await reply.send(delta({ content: 'Energy currency.' }, 'stop'));
    await reply.drop();
    expect(saved().messages[1]!.content).toBe('Energy currency.');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

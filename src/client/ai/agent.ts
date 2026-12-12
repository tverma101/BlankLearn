/**
 * The browser-side tool loop (AI-4): ask the model, run the tools it calls,
 * send their results back, and repeat until it answers in words or the step
 * limit is reached. Every request goes to the learner's chosen provider
 * through streamEvents; nothing here talks to BlankLearn's server, and what
 * a tool does is up to the runner the caller passes in.
 */
import { AiError, lengthLimited, redact, streamEvents, type AgentTurn, type ChatRequest, type ToolCall } from './providers';

/** Model replies that may call tools before the loop stops and says so. */
export const MAX_TOOL_STEPS = 24;

/** A tool result longer than this is cut before it is sent back. */
export const MAX_TOOL_RESULT_CHARS = 8_000;

/** Runs one call with its parsed arguments; the value is sent back as JSON. Throw to report a tool error. */
export type ToolRunner = (call: ToolCall, args: unknown, signal: AbortSignal) => Promise<unknown>;

export type AgentProgress = {
  /** The reply being written in this step, so far. */
  onText?: (text: string) => void;
  /** Everything the model has thought in this run, so far. */
  onReasoning?: (text: string) => void;
  /** A call has started arriving; its arguments are still streaming. */
  onCallStart?: (id: string, name: string) => void;
  /** Every turn this run has added, after each step and each tool result. */
  onTurns?: (turns: readonly AgentTurn[]) => void;
};

export type AgentResult = {
  /** The turns this run added: replies, their calls and the tool results. */
  turns: AgentTurn[];
  /**
   * "done" when the model answered in words; "cut" when that answer ran out of
   * room; "limit" when it was still calling tools after MAX_TOOL_STEPS.
   */
  stopped: 'done' | 'cut' | 'limit';
};

/** The result text sent back to the model: JSON, cut to size, with the key removed. */
export function toolResultText(value: unknown, apiKey: string): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null');
  } catch {
    text = JSON.stringify({ error: 'The tool returned something that could not be sent.' });
  }
  if (text.length > MAX_TOOL_RESULT_CHARS) text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}…(cut to ${MAX_TOOL_RESULT_CHARS} characters)`;
  return redact(text, apiKey);
}

/** The arguments as a value, or an error the model can act on. */
export function parseArguments(call: ToolCall): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(call.arguments.trim() || '{}') as unknown };
  } catch (err) {
    const why = err instanceof Error ? err.message : 'not JSON';
    return { ok: false, error: `The arguments for ${call.name} were not valid JSON (${why}). Call it again with a JSON object.` };
  }
}

/** Tool results sent back in full per request; older ones beyond this are shortened. */
export const MAX_TOOL_HISTORY_CHARS = 48_000;
const SHORT_RESULT_CHARS = 400;

/** The turns to send: a long run keeps its newest tool results whole and shortens the older ones. */
export function shortenOldResults(turns: readonly AgentTurn[]): AgentTurn[] {
  let room = MAX_TOOL_HISTORY_CHARS;
  return [...turns]
    .reverse()
    .map((turn) => {
      if (turn.role !== 'tool' || turn.content.length <= SHORT_RESULT_CHARS) return turn;
      room -= turn.content.length;
      return room >= 0 ? turn : { ...turn, content: `${turn.content.slice(0, SHORT_RESULT_CHARS)}…(shortened to save space; call ${turn.name} again if you need it)` };
    })
    .reverse();
}

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

/**
 * Run the loop. Calls in one reply run one at a time, in the order the model
 * sent them, so the same reply always has the same effect. Aborting the
 * signal stops the stream and any tool waiting on it (AbortError).
 */
export async function runAgent(
  req: ChatRequest,
  run: ToolRunner,
  signal: AbortSignal,
  progress: AgentProgress = {},
  fetchImpl: typeof fetch = fetch
): Promise<AgentResult> {
  const turns: AgentTurn[] = [];
  const report = () => progress.onTurns?.([...turns]);
  let reasoning = '';
  for (let step = 0; ; step += 1) {
    let text = '';
    let finish = '';
    let reasoningContent = '';
    let thoughtThisStep = false;
    const calls: ToolCall[] = [];
    for await (const event of streamEvents({ ...req, messages: [...req.messages, ...shortenOldResults(turns)] }, signal, fetchImpl)) {
      if (event.type === 'text') {
        text += event.text;
        progress.onText?.(text);
      } else if (event.type === 'reasoning') {
        if (!thoughtThisStep && reasoning) reasoning += '\n\n';
        thoughtThisStep = true;
        reasoning += event.text;
        if (event.returned) reasoningContent += event.text;
        progress.onReasoning?.(reasoning);
      } else if (event.type === 'finish') finish = event.reason;
      else if (event.type === 'tool-call-start') progress.onCallStart?.(event.id, event.name);
      else if (event.type === 'tool-call-end') calls.push(event.call);
    }
    if (!calls.length) {
      const cut = lengthLimited(finish);
      if (cut && !text.trim()) throw new AiError('The model used its whole reply on thinking and never got to an answer. Ask for something smaller, or pick another model.');
      turns.push({ role: 'assistant', content: text });
      report();
      return { turns, stopped: cut ? 'cut' : 'done' };
    }
    turns.push({ role: 'assistant', content: text, toolCalls: calls, ...(reasoningContent ? { reasoningContent } : {}) });
    report();
    for (const call of calls) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      const parsed = parseArguments(call);
      let result: unknown;
      if (!parsed.ok) result = { error: parsed.error };
      else {
        try {
          result = await run(call, parsed.value, signal);
        } catch (err) {
          if (isAbort(err)) throw err;
          result = { error: err instanceof Error ? err.message : 'The tool failed.' };
        }
      }
      turns.push({ role: 'tool', callId: call.id, name: call.name, content: toolResultText(result, req.apiKey) });
      report();
    }
    if (step + 1 >= MAX_TOOL_STEPS) return { turns, stopped: 'limit' };
  }
}

/** What the conversation says when the loop hits its step limit. */
export const LIMIT_NOTE = `Stopped after ${MAX_TOOL_STEPS} rounds of tool use so this request can't run on forever. Ask again to carry on.`;

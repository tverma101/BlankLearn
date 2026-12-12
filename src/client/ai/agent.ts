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

/**
 * The same call (tool and arguments) this many times in a row means the model
 * is stuck, so the run stops instead of making it again. This is opencode's
 * "doom loop" rule (three identical calls); opencode asks the user, and here
 * the run stops and says so.
 */
export const REPEAT_LIMIT = 3;

/** This many failed calls in a row (bad arguments, unknown tool, tool error) stops the run. */
export const FAILURE_LIMIT = 5;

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
   * room; "limit" when it was still calling tools after MAX_TOOL_STEPS;
   * "repeat" when it made the same call REPEAT_LIMIT times in a row;
   * "failing" when FAILURE_LIMIT calls in a row failed.
   */
  stopped: 'done' | 'cut' | 'limit' | 'repeat' | 'failing';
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

/** Whether a tool result reports a failure: the shape every failure here takes. */
const failed = (result: unknown) => typeof result === 'object' && result !== null && typeof (result as { error?: unknown }).error === 'string';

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
  let lastCall = '';
  let repeats = 0;
  let failures = 0;
  for (let step = 0; ; step += 1) {
    let text = '';
    let finish = '';
    let incomplete = false;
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
      else if (event.type === 'incomplete') incomplete = true;
      else if (event.type === 'tool-call-start') progress.onCallStart?.(event.id, event.name);
      else if (event.type === 'tool-call-end') calls.push(event.call);
    }
    // A stream that stopped midway: keep the text as a cut reply, and do
    // not run tool calls whose arguments may have been cut with it.
    if (incomplete) {
      turns.push({ role: 'assistant', content: text });
      report();
      return { turns, stopped: 'cut' };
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
    for (const [i, call] of calls.entries()) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      const key = `${call.name}\u0000${call.arguments.trim()}`;
      repeats = key === lastCall ? repeats + 1 : 1;
      lastCall = key;
      if (repeats >= REPEAT_LIMIT) {
        // Every call in the reply still gets a result, so the turns stay a valid transcript.
        for (const skipped of calls.slice(i)) {
          turns.push({ role: 'tool', callId: skipped.id, name: skipped.name, content: toolResultText({ error: 'Not run: the same call was made too many times in a row.' }, req.apiKey) });
        }
        report();
        return { turns, stopped: 'repeat' };
      }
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
      failures = failed(result) ? failures + 1 : 0;
      if (failures >= FAILURE_LIMIT) {
        for (const skipped of calls.slice(i + 1)) {
          turns.push({ role: 'tool', callId: skipped.id, name: skipped.name, content: toolResultText({ error: 'Not run: too many calls in a row failed.' }, req.apiKey) });
        }
        report();
        return { turns, stopped: 'failing' };
      }
    }
    if (step + 1 >= MAX_TOOL_STEPS) return { turns, stopped: 'limit' };
  }
}

/** What the conversation says when the loop hits its step limit. */
export const LIMIT_NOTE = `Stopped after ${MAX_TOOL_STEPS} rounds of tool use so this request can't run on forever. Ask again to carry on.`;

/** What the conversation says when the loop stops early, if it did. */
export function stopNote(stopped: AgentResult['stopped']): string {
  if (stopped === 'limit') return LIMIT_NOTE;
  if (stopped === 'repeat') return `Stopped: the model made the same tool call ${REPEAT_LIMIT} times in a row, so it looked stuck. Ask again, or try another model.`;
  if (stopped === 'failing') return `Stopped after ${FAILURE_LIMIT} tool calls in a row failed, so this request couldn't go round in circles. Ask again, or try another model.`;
  return '';
}
